import puppeteer from 'puppeteer-core';
// Phase 2 UI flow: press pull, hole, revolve, mirror, pattern, shell, measure.
const OUT = process.env.SHOTS ?? '/tmp';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let shot = 0;
const snap = async (name) => page.screenshot({ path: `${OUT}/p${String(++shot).padStart(2, '0')}-${name}.png` });
const st = () => page.evaluate(() => { const s = window.__cadgod.getState(); return { mode: s.mode.kind, feature: s.feature?.draft.type, input: s.feature?.input, status: Object.fromEntries(Object.entries(s.regen?.status ?? {}).map(([k, v]) => [s.doc.features.find((f) => f.id === k)?.name ?? k, v.state + (v.message ? ':' + v.message : '')])), bodies: s.regen?.bodies.map((b) => `${b.name}:${Math.round(b.volume)}:${b.mesh.faces.length}f`) }; });
const toPage = (p) => page.evaluate((p) => { const vp = window.__cadgod.vp; const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(p[0], p[1], p[2])); return [r.left + q.x, r.top + q.y]; }, p);
const sketchToPage = (u, v) => page.evaluate((u, v) => {
  const vp = window.__cadgod.vp; const s = window.__cadgod.getState();
  const fr = s.regen?.sketches[s.sketch.id]?.frame;
  const w = [0,1,2].map((i) => fr.o[i] + fr.x[i] * u + fr.y[i] * v);
  const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor;
  const q = vp.cam.project(new V(w[0], w[1], w[2])); return [r.left + q.x, r.top + q.y];
}, u, v);
const clickXY = async (xy) => { await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(60); await page.mouse.click(xy[0], xy[1]); await sleep(220); };
const key = async (k) => { await page.keyboard.press(k); await sleep(200); };
const ctrl = async (k) => { await page.keyboard.down('Control'); await page.keyboard.press(k); await page.keyboard.up('Control'); await sleep(300); };
const typeIn = async (t) => { await page.keyboard.type(t, { delay: 25 }); await sleep(100); };
const palette = async (label) => { await ctrl('k'); await typeIn(label); await sleep(200); await key('Enter'); await sleep(900); };
const btn = (text) => page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t)?.click(), text);
const vols = async () => (await st()).bodies;
const check = (label, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${info ? ' ' + info : ''}`); if (!cond) process.exitCode = 1; };
const bodyVol = async () => page.evaluate(() => window.__cadgod.getState().regen.bodies.map((b) => b.volume));
const lastStatus = async () => page.evaluate(() => { const s = window.__cadgod.getState(); const f = s.doc.features[s.doc.features.length - 1]; const r = s.regen.status[f.id]; return `${f.type}:${r?.state}${r?.message ? ':' + r.message : ''}`; });

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(500);

// --- block 40 x 30 x 20
await page.evaluate(() => [...document.querySelectorAll('.trow')].find((r) => r.textContent.includes('Origin'))?.querySelector('.twist')?.click());
await sleep(200);
await page.evaluate(() => [...document.querySelectorAll('.trow')].find((r) => r.textContent.includes('XY plane'))?.click());
await sleep(150);
await key('s'); await sleep(900);
await key('r');
await clickXY(await sketchToPage(0, 0));
await clickXY(await sketchToPage(40, 30));
await key('Escape');
await ctrl('Enter'); await sleep(600);
await key('e'); await sleep(1200);
await typeIn('20'); await key('Enter'); await sleep(600); await key('Enter'); await sleep(1500);
let v = await bodyVol();
const block = v[0];
const foot = block / 20;
check('block', Math.abs(block - 24000) < 300, JSON.stringify(await vols()));
await page.evaluate(() => window.__cadgod.vp.setView('iso')); await sleep(800);

// --- press pull top face +5 (Q)
await clickXY(await toPage([20, 15, 20]));
await key('q'); await sleep(1200);
await snap('presspull-preview');
await typeIn('5'); await key('Enter'); await sleep(800);
check('press pull preview', (await st()).feature === 'pressPull', JSON.stringify(await st()));
await key('Enter'); await sleep(1500);
v = await bodyVol();
check('press pull', Math.abs(v[0] - foot * 25) < 1e-3 * block, JSON.stringify(await vols()));

// --- hole: sketch points on the moved top face
await clickXY(await toPage([20, 15, 25]));
await key('s'); await sleep(1200);
await key('.');
await clickXY(await sketchToPage(10, 10));
await clickXY(await sketchToPage(30, 20));
await key('Escape');
await ctrl('Enter'); await sleep(700);
await key('h'); await sleep(1500);
await snap('hole-preview');
console.log('hole draft', JSON.stringify(await st()));
console.log('focus before enter', await page.evaluate(() => document.activeElement?.tagName + '.' + document.activeElement?.className));
await key('Enter'); await sleep(1500);
console.log('after hole enter', JSON.stringify(await st()), JSON.stringify(await page.evaluate(() => window.__cadgod.getState().toasts)));
console.log('LOGS so far', logs.join('\n'));
v = await bodyVol();
check('hole', Math.abs(v[0] - (foot * 25 - 2 * Math.PI * 9 * 25)) < 2, JSON.stringify(await vols()) + ' ' + (await lastStatus()));

// --- revolve: XZ sketch, rectangle + construction axis
await page.evaluate(() => [...document.querySelectorAll('.trow')].find((r) => r.textContent.includes('XZ plane'))?.click());
await sleep(150);
await key('s'); await sleep(1200);
// zoom out so the revolve sketch (beside the block) is on screen
await page.mouse.move(800, 500);
for (let i = 0; i < 6; i++) { await page.mouse.wheel({ deltaY: 240 }); await sleep(60); }
await sleep(500);
await key('r');
await clickXY(await sketchToPage(60, 0));
await clickXY(await sketchToPage(70, 20));
await key('Escape');
await key('l');
await clickXY(await sketchToPage(80, -5));
await clickXY(await sketchToPage(80, 30));
await key('Escape'); await key('Escape');
// select the axis line with the select tool and make it construction
await clickXY(await sketchToPage(80, 12));
console.log('sketch sel', JSON.stringify(await page.evaluate(() => window.__cadgod.getState().sketch?.selection)));
await key('x'); await sleep(300);
await snap('revolve-sketch');
await ctrl('Enter'); await sleep(700);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.title?.startsWith('Revolve'))?.click());
await sleep(1500);
console.log('revolve draft', JSON.stringify(await st()));
await snap('revolve-preview');
await key('Enter'); await sleep(1500);
v = await bodyVol();
check('revolve', v.length === 2 && Math.abs(v[1] - Math.PI * 300 * 20) < 0.1 * Math.PI * 300 * 20 && (await lastStatus()) === 'revolve:ok', JSON.stringify(await vols()) + ' ' + (await lastStatus()));

// --- mirror the ring across YZ (separate body)
await page.evaluate(() => window.__cadgod.setState({ selection: [{ kind: 'body', body: window.__cadgod.getState().regen.bodies[1].id }] }));
await palette('Mirror');
console.log('mirror draft', JSON.stringify(await st()));
await page.evaluate(() => [...document.querySelectorAll('.picker button')].find((b) => b.textContent === 'YZ')?.click());
await sleep(300);
await page.evaluate(() => [...document.querySelectorAll('label.toggle')].find((l) => l.textContent.includes('Join with'))?.querySelector('input')?.click());
await sleep(1200);
await key('Enter'); await sleep(1500);
v = await bodyVol();
check('mirror', v.length === 3 && Math.abs(v[2] - v[1]) < 1e-6 * v[1], JSON.stringify(await vols()) + ' ' + (await lastStatus()));

// --- circular pattern of the mirrored ring about Z, 3 instances, joined copies are separate solids
await page.evaluate(() => window.__cadgod.setState({ selection: [{ kind: 'body', body: window.__cadgod.getState().regen.bodies[2].id }] }));
await palette('Pattern');
await page.evaluate(() => [...document.querySelectorAll('.field')].find((f) => f.textContent.startsWith('Count'))?.querySelector('input')?.focus());
await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
await typeIn('3'); await key('Enter'); await sleep(1500);
console.log('pattern draft', JSON.stringify(await st()));
await snap('pattern-preview');
await page.evaluate(() => document.activeElement?.blur()); await sleep(200);
await key('Enter'); await sleep(1800);
console.log('after pattern', JSON.stringify(await st()), await lastStatus());
check('pattern', (await lastStatus()).startsWith('pattern:ok') && (await vols()).length === 5, JSON.stringify(await vols()));

await page.evaluate(() => window.__cadgod.vp.fit?.()); await sleep(600);
await snap('model');

// --- measure: top face to bottom face of the block
await page.evaluate(() => window.__cadgod.vp.setView('front')); await sleep(800);
await page.evaluate(() => window.__cadgod.setState({ selection: [] }));
await key('i'); await sleep(400);
const ids = await page.evaluate(() => {
  const b = window.__cadgod.getState().regen.bodies[0];
  const top = b.mesh.faces.findIndex((f) => f.type === 'plane' && f.normal[2] > 0.99 && Math.abs(f.center[2] - 25) < 1e-6);
  const bot = b.mesh.faces.findIndex((f) => f.type === 'plane' && f.normal[2] < -0.99);
  return { body: b.id, top, bot, topName: b.mesh.faces[top]?.name, botName: b.mesh.faces[bot]?.name };
});
await page.evaluate(async (ids) => {
  const { measurePick } = await import('/src/state/measure.ts');
  measurePick({ kind: 'face', body: ids.body, index: ids.top, name: ids.topName, point: [0, 0, 25] });
  measurePick({ kind: 'face', body: ids.body, index: ids.bot, name: ids.botName, point: [0, 0, 0] });
}, ids);
await sleep(1200);
const m = await page.evaluate(() => window.__cadgod.getState().measure?.result?.props);
console.log('measure', JSON.stringify(m));
check('measure distance', m?.find((p) => p.label === 'Minimum distance')?.value > 24.99 && m.find((p) => p.label === 'Minimum distance').value < 25.01);
check('measure angle', Math.abs((m?.find((p) => p.label === 'Angle')?.value ?? -1) - Math.PI) < 1e-6);
await snap('measure');
await key('Escape'); await sleep(300);

// --- shell the block, opening the top face
await page.evaluate(() => window.__cadgod.vp.setView('iso')); await sleep(600);
await clickXY(await toPage([5, 25, 25]));
await palette('Shell');
console.log('shell draft', JSON.stringify(await st()));
await key('Enter'); await sleep(2000);
console.log('after shell', JSON.stringify(await st()), await lastStatus());
check('shell', (await lastStatus()).startsWith('shell:ok'));
await snap('shell');

// undo / redo across the new features
await ctrl('z'); await sleep(1500);
check('undo shell', !(await page.evaluate(() => window.__cadgod.getState().doc.features.some((f) => f.type === 'shell'))));
await ctrl('y'); await sleep(1500);
check('redo shell', (await lastStatus()).startsWith('shell:ok'));

console.log('LOGS', logs.filter((l) => !l.includes('Download the React DevTools')).join('\n'));
await browser.close();
