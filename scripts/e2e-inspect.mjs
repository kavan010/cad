import puppeteer from 'puppeteer-core';
// Phase 3 inspect tools: materials + mass, interference, section view.
const OUT = process.env.SHOTS ?? '/tmp';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;
const snap = async (name) => page.screenshot({ path: `${OUT}/i${String(++shot).padStart(2, '0')}-${name}.png` });
const key = async (k) => { await page.keyboard.press(k); await sleep(200); };
const ctrl = async (k) => { await page.keyboard.down('Control'); await page.keyboard.press(k); await page.keyboard.up('Control'); await sleep(300); };
const typeIn = async (t) => { await page.keyboard.type(t, { delay: 25 }); await sleep(100); };
const palette = async (label) => { await ctrl('k'); await typeIn(label); await sleep(200); await key('Enter'); await sleep(900); };
const check = (label, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${info ? ' ' + info : ''}`); if (!cond) process.exitCode = 1; };

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(400);
// two overlapping 20 mm cubes built from code
await page.evaluate(async () => {
  const F = await import('/src/doc/factory.ts');
  const { addLine, addConstraint } = await import('/src/sketch/edit.ts');
  const { buildArrangement } = await import('/src/sketch/regions.ts');
  const { curvesFromSketch } = await import('/src/sketch/geom.ts');
  const { commit, scheduleRegen } = await import('/src/state/doc.ts');
  const rect = (sk, x0, y0, x1, y1) => {
    const L = [addLine(sk, [x0, y0], [x1, y0]), addLine(sk, [x1, y0], [x1, y1]), addLine(sk, [x1, y1], [x0, y1]), addLine(sk, [x0, y1], [x0, y0])];
    for (let i = 0; i < 4; i++) addConstraint(sk, 'coincident', [L[i].p2, L[(i + 1) % 4].p1]);
  };
  const prof = (s) => { const r = buildArrangement(curvesFromSketch(s.data)).regions[0]; return [{ sketch: s.id, curves: r.curves, holes: r.holeCurves, pt: r.pt }]; };
  commit('setup', (d) => {
    const s1 = F.makeSketch(d, { kind: 'origin', plane: 'XY' }); rect(s1.data, 0, 0, 20, 20); s1.visible = false; d.features.push(s1);
    d.features.push(F.makeExtrude(d, { profiles: prof(s1), distance: 20 }));
    const s2 = F.makeSketch(d, { kind: 'origin', plane: 'XY' }); rect(s2.data, 10, 0, 30, 20); s2.visible = false; d.features.push(s2);
    d.features.push(F.makeExtrude(d, { profiles: prof(s2), distance: 20, op: 'new' }));
  });
  scheduleRegen();
});
await sleep(1500);
await page.evaluate(() => window.__cadgod.vp.setView('iso')); await sleep(600);
check('two bodies', (await page.evaluate(() => window.__cadgod.getState().regen.bodies.length)) === 2);

// interference
await palette('Interference');
await sleep(800);
const inter = await page.evaluate(() => window.__cadgod.getState().interference);
check('interference found', inter?.pairs.length === 1 && Math.abs(inter.pairs[0].volume - 4000) < 1e-6, JSON.stringify(inter && { n: inter.pairs.length, v: inter.pairs[0]?.volume }));
await snap('interference');
await key('Escape');
check('interference closed', !(await page.evaluate(() => window.__cadgod.getState().interference)));

// materials + mass
await page.evaluate(() => window.__cadgod.setState({ selection: [{ kind: 'body', body: window.__cadgod.getState().regen.bodies[0].id }] }));
await sleep(300);
await page.evaluate(() => {
  const sel = [...document.querySelectorAll('.field')].find((f) => f.textContent.startsWith('Material'))?.querySelector('select');
  sel.value = 'steel';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(600);
const mass = await page.evaluate(() => [...document.querySelectorAll('.kv .k')].find((k) => k.textContent === 'Mass')?.nextElementSibling?.textContent);
check('steel mass', mass === '62.80 g', mass);
await page.evaluate(() => window.__cadgod.setState({ selection: [{ kind: 'body', body: window.__cadgod.getState().regen.bodies[1].id }] }));
await sleep(300);
await page.evaluate(() => {
  const sel = [...document.querySelectorAll('.field')].find((f) => f.textContent.startsWith('Material'))?.querySelector('select');
  sel.value = 'brass';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(600);
await page.evaluate(() => window.__cadgod.setState({ selection: [] }));
await sleep(400);
await snap('materials');
await ctrl('z'); await sleep(500);
check('undo material', (await page.evaluate(() => window.__cadgod.getState().doc.bodies[window.__cadgod.getState().regen.bodies[1].id]?.material)) === undefined);
await ctrl('y'); await sleep(500);

// section on XZ
await page.evaluate(() => window.__cadgod.setState({ selection: [{ kind: 'plane', plane: 'XZ' }] }));
await palette('Section Analysis');
await sleep(500);
check('section on', !!(await page.evaluate(() => window.__cadgod.getState().section)));
await page.evaluate(() => {
  const r = document.querySelector('.section-card input[type=range]');
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(r, '-10');
  r.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(700);
await page.evaluate(() => window.__cadgod.vp.setView('iso')); await sleep(700);
await snap('section');
check('section offset', Math.abs((await page.evaluate(() => window.__cadgod.getState().section?.offset)) + 10) < 0.2);
await page.evaluate(() => [...document.querySelectorAll('.section-card button')].find((b) => b.title === 'Close section')?.click());
await sleep(400);
check('section closed', !(await page.evaluate(() => window.__cadgod.getState().section)));
console.log('LOGS', logs.filter((l) => !l.includes('React DevTools')).join('\n'));
await browser.close();
