import puppeteer from 'puppeteer-core';
// Move / rotate placed components: face click -> toolbar -> gizmo drags, turn 90°, undo.
const OUT = process.env.SHOTS ?? '/tmp';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info', 'log'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (label, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${info ? ' ' + info : ''}`); if (!cond) process.exitCode = 1; };
const st = (fn, ...a) => page.evaluate(fn, ...a);
const placement = () => st(() => { const f = window.__cadgod.getState().doc.features.find((x) => x.type === 'component'); return { pos: f.placement.pos.map((v) => Math.round(v * 1000) / 1000), rot: f.placement.rot.map((v) => Math.round((v * 180) / Math.PI)) }; });
// project a world point to page coordinates
const toPage = (p) => st((p) => { const vp = window.__cadgod.vp; const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(p[0], p[1], p[2])); return [r.left + q.x, r.top + q.y]; }, p);
const gizmoFrame = () => st(() => { const s = window.__cadgod.getState(); const vp = window.__cadgod.vp; const f = s.doc.features.find((x) => x.type === 'component'); const bs = s.regen.bodies.filter((b) => b.comp === f.id); const c = [0, 1, 2].map((k) => (Math.min(...bs.map((b) => b.bbox[0][k])) + Math.max(...bs.map((b) => b.bbox[1][k]))) / 2); const V = vp.cam.target.constructor; return { c, scale: vp.cam.worldPerPixel(new V(c[0], c[1], c[2])) * 95 }; });
await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 90000 });
await sleep(400);
// insert a NEMA 17 at the origin through the palette
await page.mouse.click(800, 500);
await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
await sleep(300);
await page.keyboard.type('nema 17');
await sleep(400);
await page.keyboard.press('Enter');
await page.waitForFunction(() => !!window.__cadgod.getState().placing?.parts, { timeout: 20000 });
await page.keyboard.press('Enter');
await page.waitForFunction(() => window.__cadgod.getState().regen?.bodies.length === 3, { timeout: 20000 });
await sleep(500);
await st(() => { window.__cadgod.vp.setView('iso'); window.__cadgod.vp.fitAll(false); window.__cadgod.setState({ selection: [] }); });
await sleep(800);
const p0 = await placement();
// click the motor's top (mounting) face, away from the pilot
// the motor body's top face (mounting face), off the pilot and the holes
const bodyTop = () => st(() => { const s = window.__cadgod.getState(); const b = s.regen.bodies.find((x) => x.name === 'Motor body'); return b.bbox; });
let bb = await bodyTop();
const faceAt = (bb) => [(bb[0][0] + bb[1][0]) / 2 + 6, (bb[0][1] + bb[1][1]) / 2 - 17, bb[1][2]];
const top = await toPage(faceAt(bb));
await page.mouse.move(top[0], top[1], { steps: 4 });
await sleep(300);

await page.mouse.click(top[0], top[1]);
await sleep(500);
const toolbar = await st(() => [...document.querySelectorAll('.mini-toolbar .tool span')].map((x) => x.textContent));

check('clicking a component face offers component actions', toolbar.includes('Move / Rotate') && toolbar.includes('Turn 90°') && toolbar.includes('Reposition'), JSON.stringify(toolbar));
await st(() => [...document.querySelectorAll('.mini-toolbar .tool')].find((b) => b.textContent.includes('Move / Rotate')).click());
await sleep(500);
check('gizmo mode on', await st(() => !!window.__cadgod.getState().transforming));
await page.screenshot({ path: `${OUT}/transform-gizmo.png` });
// drag the X arrow
let g = await gizmoFrame();
const a0 = await toPage([g.c[0] + g.scale * 0.6, g.c[1], g.c[2]]);
const a1 = await toPage([g.c[0] + g.scale * 1.0, g.c[1], g.c[2]]);
const dir = [a1[0] - a0[0], a1[1] - a0[1]];
const len = Math.hypot(dir[0], dir[1]);
await page.mouse.move(a0[0], a0[1], { steps: 3 });
await sleep(150);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(a0[0] + (dir[0] / len) * 12 * i, a0[1] + (dir[1] / len) * 12 * i);
await sleep(200);
const hud = await st(() => document.querySelector('.gizmo-hud')?.textContent);
await page.screenshot({ path: `${OUT}/transform-drag.png` });
await page.mouse.up();
await sleep(1500);
const p1 = await placement();
check('dragging the X arrow moves only along X', p1.pos[0] > p0.pos[0] + 5 && p1.pos[1] === p0.pos[1] && p1.pos[2] === p0.pos[2], `${JSON.stringify(p0.pos)} -> ${JSON.stringify(p1.pos)} (hud "${hud}")`);
// rotate with the Z ring: quarter turn counter-clockwise
g = await gizmoFrame();
const ring = async (deg) => toPage([g.c[0] + Math.cos((deg * Math.PI) / 180) * g.scale * 0.72, g.c[1] + Math.sin((deg * Math.PI) / 180) * g.scale * 0.72, g.c[2]]);
const r0 = await ring(225);
await page.mouse.move(r0[0], r0[1], { steps: 3 });
await sleep(150);
await page.mouse.down();
for (let d = 230; d <= 315; d += 5) { const p = await ring(d); await page.mouse.move(p[0], p[1]); }
await sleep(150);
const hud2 = await st(() => document.querySelector('.gizmo-hud')?.textContent);
await page.mouse.up();
await sleep(1500);
const p2 = await placement();
check('dragging the Z ring rotates in 15° steps', ((p2.rot[2] - p1.rot[2] + 360) % 360) === 90, `${p1.rot} -> ${p2.rot} (hud "${hud2}")`);
const centre2 = await gizmoFrame();
check('rotation is about the part centre (centre stays put)', Math.hypot(centre2.c[0] - g.c[0], centre2.c[1] - g.c[1]) < 1e-3, `${g.c} -> ${centre2.c}`);
// Esc leaves gizmo mode; Turn 90° from a face
await page.keyboard.press('Escape');
await sleep(300);
check('Esc ends gizmo mode', await st(() => !window.__cadgod.getState().transforming));
bb = await bodyTop();
const top2 = await toPage(faceAt(bb));
await page.mouse.click(top2[0], top2[1]);
await sleep(400);
await st(() => [...document.querySelectorAll('.mini-toolbar .tool')].find((b) => b.textContent.includes('Turn 90°')).click());
await sleep(1500);
const p3 = await placement();
check('Turn 90° about the clicked face', ((p3.rot[2] - p2.rot[2] + 360) % 360) === 90, `${p2.rot} -> ${p3.rot}`);
// undo restores the previous rotation
await page.mouse.move(800, 900);
await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
await sleep(1200);
const p4 = await placement();
check('undo reverts one step', JSON.stringify(p4.rot) === JSON.stringify(p2.rot), `${p4.rot}`);
await page.screenshot({ path: `${OUT}/transform-done.png` });
console.log('LOGS', logs.filter((l) => !l.includes('React DevTools')).join('\n'));
await browser.close();
