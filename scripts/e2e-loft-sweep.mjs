import puppeteer from 'puppeteer-core';
// Loft and sweep through the UI: profile picks, section order, path pick.
const OUT = process.env.SHOTS ?? '/tmp';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;
const snap = async (name) => page.screenshot({ path: `${OUT}/ls${String(++shot).padStart(2, '0')}-${name}.png` });
const st = () => page.evaluate(() => { const s = window.__cadgod.getState(); return { mode: s.mode.kind, feature: s.feature?.draft.type, input: s.feature?.input, draft: s.feature ? { profiles: s.feature.draft.profiles?.length, path: s.feature.draft.path } : null, status: Object.fromEntries(Object.entries(s.regen?.status ?? {}).map(([k, v]) => [s.doc.features.find((f) => f.id === k)?.name ?? k, v.state + (v.message ? ':' + v.message : '')])), bodies: s.regen?.bodies.map((b) => `${b.name}:${Math.round(b.volume)}:${b.mesh.faces.length}f`) }; });
const toPage = (p) => page.evaluate((p) => { const vp = window.__cadgod.vp; const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(p[0], p[1], p[2])); return [r.left + q.x, r.top + q.y]; }, p);
const sketchToPage = (u, v) => page.evaluate((u, v) => {
  const vp = window.__cadgod.vp; const s = window.__cadgod.getState();
  const fr = s.regen?.sketches[s.sketch.id]?.frame;
  const w = [0,1,2].map((i) => fr.o[i] + fr.x[i] * u + fr.y[i] * v);
  const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor;
  const q = vp.cam.project(new V(w[0], w[1], w[2])); return [r.left + q.x, r.top + q.y];
}, u, v);
const clickXY = async (xy) => { await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(60); await page.mouse.click(xy[0], xy[1]); await sleep(250); };
const inSketch = () => page.waitForFunction(() => { const s = window.__cadgod.getState(); return s.sketch && s.regen?.sketches[s.sketch.id]; }, { timeout: 10000 });
const key = async (k) => { await page.keyboard.press(k); await sleep(200); };
const ctrl = async (k) => { await page.keyboard.down('Control'); await page.keyboard.press(k); await page.keyboard.up('Control'); await sleep(300); };
const typeIn = async (t) => { await page.keyboard.type(t, { delay: 25 }); await sleep(100); };
const palette = async (label) => { await ctrl('k'); await typeIn(label); await sleep(200); await key('Enter'); await sleep(900); };
const check = (label, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${info ? ' ' + info : ''}`); if (!cond) process.exitCode = 1; };
const row = (t) => page.evaluate((t) => [...document.querySelectorAll('.trow')].find((r) => r.textContent.includes(t))?.click(), t);

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(500);
await page.evaluate(() => [...document.querySelectorAll('.trow')].find((r) => r.textContent.includes('Origin'))?.querySelector('.twist')?.click());
await sleep(200);

// section 1: 30 x 30 square on XY
await row('XY plane'); await sleep(150);
await key('s'); await inSketch(); await sleep(900);
await key('r');
await clickXY(await sketchToPage(-15, -15));
await clickXY(await sketchToPage(15, 15));
await key('Escape');
await ctrl('Enter'); await sleep(600);
// offset plane 40 above XY
await row('XY plane'); await sleep(150);
await palette('Offset Plane');
await typeIn('40'); await key('Enter'); await sleep(500); await key('Enter'); await sleep(1000);
// section 2: circle r 8 on the offset plane
await page.evaluate(() => window.__cadgod.setState({ selection: [{ kind: 'plane', plane: window.__cadgod.getState().doc.features.find((f) => f.type === 'plane').id }] }));
await key('s'); await inSketch(); await sleep(900);
await key('c');
await clickXY(await sketchToPage(0, 0));
await clickXY(await sketchToPage(8, 0));
await key('Escape');
await ctrl('Enter'); await sleep(700);
await page.evaluate(() => window.__cadgod.vp.setView('iso')); await sleep(800);

// loft: pick the square region then the circle region
await palette('Loft');
await clickXY(await toPage([10, 10, 0]));
await clickXY(await toPage([0, 4, 40]));
console.log('loft draft', JSON.stringify(await st()));
await snap('loft-preview');
check('loft has two sections', (await st()).draft?.profiles === 2);
await key('Enter'); await sleep(1500);
let s = await st();
check('loft', s.status.Loft1 === 'ok' && s.bodies.length === 1 && Number(s.bodies[0].split(':')[1]) > Math.PI * 64 * 40, JSON.stringify(s));

// sweep: circle profile on YZ at the origin, path = L-shaped line chain on XZ
await page.evaluate(() => window.__cadgod.setState({ selection: [] }));
await page.evaluate(() => {
  window.__modeLog = [];
  const orig = window.__cadgod.setState;
  let prev = window.__cadgod.getState().mode.kind;
  setInterval(() => { const m = window.__cadgod.getState().mode.kind; if (m !== prev) { window.__modeLog.push(prev + '->' + m + ' @' + performance.now().toFixed(0)); prev = m; } }, 5);
  void orig;
});
await row('XY plane'); await sleep(150);
await key('s'); await inSketch(); await sleep(900);
await page.mouse.move(800, 500);
for (let i = 0; i < 5; i++) { await page.mouse.wheel({ deltaY: 240 }); await sleep(60); }
await sleep(400);
await key('c');
await clickXY(await sketchToPage(60, 0));
await clickXY(await sketchToPage(63, 0));
await key('Escape');
await ctrl('Enter'); await sleep(700);
// path sketch on XZ built from code (drawing in a side view is camera dependent)
await page.evaluate(async () => {
  const { makeSketch } = await import('/src/doc/factory.ts');
  const { addLine, addConstraint } = await import('/src/sketch/edit.ts');
  const { commit, scheduleRegen } = await import('/src/state/doc.ts');
  const doc = window.__cadgod.getState().doc;
  const sk = makeSketch(doc, { kind: 'origin', plane: 'XZ' });
  const a = addLine(sk.data, [60, 0], [60, 30]);
  const b = addLine(sk.data, [60, 30], [85, 30]);
  addConstraint(sk.data, 'coincident', [a.p2, b.p1]);
  commit('path', (d) => { d.features.push(sk); });
  scheduleRegen();
});
await sleep(1200);
await page.evaluate(() => window.__cadgod.vp.setView('iso')); await sleep(800);
await palette('Sweep');
await clickXY(await toPage([60, 0, 0]));
console.log('sweep after profile', JSON.stringify(await st()));
// path: click on the vertical path line
await clickXY(await toPage([60, 0, 15]));
console.log('sweep draft', JSON.stringify(await st()));
await snap('sweep-preview');
await key('Enter'); await sleep(1500);
s = await st();
check('sweep', s.status.Sweep1 === 'ok' && s.bodies.length === 2, JSON.stringify(s));
await snap('result');
console.log('LOGS', logs.filter((l) => !l.includes('React DevTools')).join('\n'));
await browser.close();
