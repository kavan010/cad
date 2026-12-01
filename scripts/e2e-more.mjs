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
const snap = async (name) => page.screenshot({ path: `${OUT}/m${String(++shot).padStart(2, '0')}-${name}.png` });
const G = (fn, ...a) => page.evaluate(fn, ...a);
const st = () => G(() => { const s = window.__cadgod.getState(); return { mode: s.mode.kind, status: Object.fromEntries(Object.entries(s.regen?.status ?? {}).map(([k, v]) => [s.doc.features.find((f) => f.id === k)?.name ?? k, v.state + (v.message ? ':' + v.message : '')])), bodies: s.regen?.bodies.map((b) => `${b.name}:${Math.round(b.volume)}:${b.mesh.faces.length}f`) }; });
const toPage = (p) => G((p) => { const vp = window.__cadgod.vp; const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(p[0], p[1], p[2])); return [r.left + q.x, r.top + q.y]; }, p);
const skPage = (u, v) => G((u, v) => { const vp = window.__cadgod.vp; const s = window.__cadgod.getState(); const fr = s.regen?.sketches[s.sketch.id]?.frame; const w = [0,1,2].map((i) => fr.o[i] + fr.x[i] * u + fr.y[i] * v); const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(w[0], w[1], w[2])); return [r.left + q.x, r.top + q.y]; }, u, v);
const clickXY = async (xy, opts) => { await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(60); await page.mouse.click(xy[0], xy[1], opts); await sleep(200); };
const key = async (k) => { await page.keyboard.press(k); await sleep(200); };
const ctrl = async (k) => { await page.keyboard.down('Control'); await page.keyboard.press(k); await page.keyboard.up('Control'); await sleep(300); };
const typeIn = async (t) => { await page.keyboard.type(t, { delay: 25 }); await sleep(100); };
const drag = async (a, b) => { await page.mouse.move(a[0], a[1], { steps: 3 }); await page.mouse.down(); await sleep(50); for (let i = 1; i <= 10; i++) { await page.mouse.move(a[0] + (b[0] - a[0]) * i / 10, a[1] + (b[1] - a[1]) * i / 10); await sleep(16); } await page.mouse.up(); await sleep(250); };
const sketchInfo = () => G(() => { const s = window.__cadgod.getState(); const d = s.doc.features.find((f) => f.id === s.sketch?.id)?.data; return { dof: s.sketch?.analysis?.dof, ok: s.sketch?.analysis?.ok, sel: s.sketch?.selection, cons: d ? Object.values(d.constraints).map((c) => c.type) : null }; });

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await G(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(400);
await G(async () => (await import('/src/state/sketch.ts')).createSketch({ kind: 'origin', plane: 'XY' }));
await sleep(900);
// two free lines
await key('l'); await clickXY(await skPage(10, 10)); await clickXY(await skPage(40, 18)); await key('Escape');
await clickXY(await skPage(10, 30)); await clickXY(await skPage(42, 45)); await key('Escape'); await key('Escape');
console.log('lines', JSON.stringify(await sketchInfo()));
// select both lines with shift-click and apply Parallel from the ribbon
await clickXY(await skPage(25, 14));
await page.keyboard.down('Shift'); await clickXY(await skPage(26, 37.5)); await page.keyboard.up('Shift');
console.log('selected', JSON.stringify((await sketchInfo()).sel));
await G(() => [...document.querySelectorAll('.tool.small')].find((b) => b.title.startsWith('Parallel'))?.click());
await sleep(400);
console.log('after parallel', JSON.stringify(await sketchInfo()));
// drag an endpoint: the other line stays parallel
const p0 = await skPage(40, 18);
await drag(p0, await skPage(45, 5));
const dirs = await G(() => { const s = window.__cadgod.getState(); const d = s.doc.features[0].data; const L = Object.values(d.entities).filter((e) => e.type === 'line' && !e.ref); return L.map((l) => { const a = d.entities[l.p1], b = d.entities[l.p2]; return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI; }); });
console.log('angles after drag (should match)', JSON.stringify(dirs.map((x) => x.toFixed(4))));
await snap('dragged');
// box select everything (left-to-right window) and delete
const tl = await skPage(0, 55), br = await skPage(60, 0);
await drag(tl, br);
console.log('box selected', JSON.stringify((await sketchInfo()).sel));
// right-click: context menu with the selection
await page.mouse.click(br[0] - 40, br[1] - 40, { button: 'right' });
await sleep(300);
console.log('context items', JSON.stringify(await G(() => [...document.querySelectorAll('.dropdown .item')].map((e) => e.textContent.trim()).slice(0, 6))));
await key('Escape');
await key('Delete');
console.log('after delete', JSON.stringify(await sketchInfo()));
await ctrl('z');
console.log('after undo', JSON.stringify((await sketchInfo()).cons?.length));
// finish, build a box via programmatic commits to keep the test short
await ctrl('Enter');
await sleep(500);
const ids = await G(async () => {
  const sk = await import('/src/state/sketch.ts');
  const { getState } = window.__cadgod;
  sk.createSketch({ kind: 'origin', plane: 'XY' });
  const edit = await import('/src/sketch/edit.ts');
  sk.sketchCommit('rect', (d) => { const a = edit.addLine(d, [0,0],[30,0]), b = edit.addLine(d,[30,0],[30,20]), c = edit.addLine(d,[30,20],[0,20]), e = edit.addLine(d,[0,20],[0,0]); edit.addConstraint(d,'coincident',[a.p2,b.p1]); edit.addConstraint(d,'coincident',[b.p2,c.p1]); edit.addConstraint(d,'coincident',[c.p2,e.p1]); edit.addConstraint(d,'coincident',[e.p2,a.p1]); });
  sk.finishSketch();
  return getState().doc.features.map((f) => f.id);
});
await sleep(600);
await key('e'); await sleep(1000); await typeIn('10'); await key('Enter'); await sleep(500); await key('Enter'); await sleep(1200);
await G(() => window.__cadgod.vp.setView('iso')); await sleep(800);
// fillet a vertical edge then edit the extrude distance: fillet must survive
await clickXY(await toPage([30, 0, 5]));
await key('f'); await sleep(900); await typeIn('3'); await key('Enter'); await sleep(500); await key('Enter'); await sleep(1200);
console.log('fillet', JSON.stringify(await st()));
await G(() => { const el = [...document.querySelectorAll('.tl-item')].find((e) => e.textContent.includes('Extrude1')); el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
await sleep(1200);
console.log('editing extrude?', JSON.stringify(await G(() => { const s = window.__cadgod.getState(); return { mode: s.mode.kind, feature: s.feature?.draft.name, fields: [...document.querySelectorAll('.field > label')].map((l) => l.textContent) }; })));
await G(() => { const inp = [...document.querySelectorAll('.field')].find((f) => f.querySelector('label')?.textContent === 'Distance')?.querySelector('input'); inp.focus(); });
await ctrl('a'); await typeIn('25'); await key('Enter'); await sleep(900);
await G(async () => (await import('/src/state/feature.ts')).okFeature());
await sleep(1500);
console.log('after editing extrude', JSON.stringify(await st()));
// offset plane from top face + project its edges in a new sketch
await clickXY(await toPage([15, 10, 25]));
await G(async () => (await import('/src/state/feature.ts')).startFeature('plane'));
await sleep(900); await key('Enter'); await sleep(1200);
console.log('plane', JSON.stringify(await st()));
await snap('plane');
// second body + combine cut
await G(async () => {
  const sk = await import('/src/state/sketch.ts');
  const edit = await import('/src/sketch/edit.ts');
  sk.createSketch({ kind: 'origin', plane: 'XZ' });
  sk.sketchCommit('circle', (d) => { edit.addCircle(d, [15, 12], 6); });
  sk.finishSketch();
});
await sleep(600);
await key('e'); await sleep(1000);
await G(() => [...document.querySelectorAll('.seg button')].find((b) => b.textContent === 'Symmetric')?.click()); await sleep(300);
await G(() => [...document.querySelectorAll('.seg button')].find((b) => b.textContent === 'New body')?.click()); await sleep(300);
await G(() => { const inp = [...document.querySelectorAll('.field')].find((f) => f.querySelector('label')?.textContent === 'Total length')?.querySelector('input'); inp.focus(); });
await ctrl('a'); await typeIn('60'); await key('Enter'); await sleep(800);
await key('Enter'); await sleep(1500);
console.log('two bodies', JSON.stringify(await st()));
await G(async () => {
  const { setState, getState } = window.__cadgod;
  const b = getState().regen.bodies;
  setState({ selection: [{ kind: 'body', body: b[0].id }, { kind: 'body', body: b[1].id }] });
  (await import('/src/state/feature.ts')).startFeature('combine');
});
await sleep(800);
await G(() => [...document.querySelectorAll('.seg button')].find((b) => b.textContent === 'Cut')?.click());
await sleep(1200);
await key('Enter'); await sleep(1500);
console.log('combined', JSON.stringify(await st()));
await G(() => window.__cadgod.vp.setView('iso')); await sleep(900);
await snap('combined');
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
