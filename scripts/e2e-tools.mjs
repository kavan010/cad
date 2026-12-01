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
const snap = async (name) => page.screenshot({ path: `${OUT}/t${String(++shot).padStart(2, '0')}-${name}.png` });
const sk = () => page.evaluate(async () => {
  const s = window.__cadgod.getState();
  const f = s.doc.features.find((x) => x.id === s.sketch?.id) ?? s.doc.features.find((x) => x.type === 'sketch');
  const { arrangementOf } = await import('/src/state/regions.ts');
  const ents = Object.values(f.data.entities);
  const count = (t) => ents.filter((e) => e.type === t && !['ax', 'ay', 'o', 'axe', 'aye'].includes(e.id)).length;
  return { tool: s.sketch?.tool, ok: s.sketch?.analysis?.ok, dof: s.sketch?.analysis?.dof, failed: s.sketch?.analysis?.failed, lines: count('line'), circles: count('circle'), arcs: count('arc'), splines: count('spline'), constraints: Object.keys(f.data.constraints).length, regions: arrangementOf(f.data).regions.length };
});
const sketchToPage = (u, v) => page.evaluate((u, v) => {
  const vp = window.__cadgod.vp; const s = window.__cadgod.getState();
  const fr = s.regen?.sketches[s.sketch.id]?.frame ?? { o: [0,0,0], x: [1,0,0], y: [0,1,0] };
  const w = [0,1,2].map((i) => fr.o[i] + fr.x[i] * u + fr.y[i] * v);
  const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor;
  const q = vp.cam.project(new V(w[0], w[1], w[2])); return [r.left + q.x, r.top + q.y];
}, u, v);
const click = async (u, v) => { const xy = await sketchToPage(u, v); await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(50); await page.mouse.click(xy[0], xy[1]); await sleep(150); };
const move = async (u, v) => { const xy = await sketchToPage(u, v); await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(100); };
const key = async (k) => { await page.keyboard.press(k); await sleep(150); };
const tool = (id) => page.evaluate(async (id) => (await import('/src/state/sketch.ts')).setSketchTool(id), id);

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(400);
await page.evaluate(async () => (await import('/src/state/sketch.ts')).createSketch({ kind: 'origin', plane: 'XY' }));
await sleep(900);
// zoom the camera to fit a 180 x 80 sketch area
await page.evaluate(() => { const vp = window.__cadgod.vp; const V = vp.cam.target.constructor; vp.cam.target.copy(new V(85, 30, 0)); vp.cam.distance = 330; vp.cam.update(); vp.requestRender(); });
await sleep(500);
// triangle with polyline + close
await tool('line');
await click(0, 0); await click(40, 0); await click(40, 30); await click(0, 0);
await sleep(200);
console.log('triangle', JSON.stringify(await sk()));
// circle
await tool('circle');
await click(60, 15); await click(70, 15);
// polygon
await tool('polygon');
await click(100, 15); await click(110, 15);
// slot
await tool('slot');
await click(130, 10); await click(160, 10); await click(145, 16);
// 3-point arc + closing line
await tool('arc3');
await click(0, 50); await click(30, 50); await click(15, 60);
await tool('line');
await click(0, 50); await click(30, 50); await key('Escape');
// spline
await tool('spline');
await click(50, 50); await click(60, 60); await click(70, 50); await click(80, 60); await key('Enter');
console.log('shapes', JSON.stringify(await sk()));
await snap('shapes');
// rectangle + corner fillet
await tool('rect');
await click(95, 40); await click(125, 62);
await tool('fillet');
await move(125, 62);
await page.keyboard.press('3'); await sleep(100); await key('Enter');
await sleep(300);
console.log('after fillet', JSON.stringify(await sk()));
// offset the circle outward by 3
await tool('offset');
await click(70, 15);
await move(73.5, 15);
await page.keyboard.press('3'); await sleep(100); await key('Enter');
await sleep(300);
console.log('after offset', JSON.stringify(await sk()));
// trim: line through the triangle extending outside, trim the outside part
await tool('line');
await click(20, -10); await click(20, 25); await key('Escape');
await tool('trim');
await move(20, -6); await click(20, -6);
await sleep(300);
console.log('after trim', JSON.stringify(await sk()));
await tool('select');
await key('Escape');
await snap('tools-done');
// finish + extrude all profiles at once via selection API
await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
await sleep(1200);
console.log('mode after finish', await page.evaluate(() => window.__cadgod.getState().mode.kind), await page.evaluate(() => document.activeElement?.tagName));
const nProfiles = await page.evaluate(async () => {
  const s = window.__cadgod.getState(); const f = s.doc.features[0];
  const { arrangementOf } = await import('/src/state/regions.ts');
  const { setState } = window.__cadgod;
  const regs = arrangementOf(f.data).regions;
  setState({ selection: regs.map((r) => ({ kind: 'profile', sketch: f.id, region: r.index, point: r.pt })) });
  return regs.length;
});
console.log('profiles', nProfiles);
await key('e');
await sleep(1500);
await key('Enter');
await sleep(2000);
const res = await page.evaluate(() => { const s = window.__cadgod.getState(); return { status: s.regen?.status, bodies: s.regen?.bodies.map((b) => ({ name: b.name, vol: Math.round(b.volume), faces: b.mesh.faces.length })) }; });
console.log('extruded', JSON.stringify(res));
await page.evaluate(() => window.__cadgod.vp.setView('iso'));
await sleep(900);
await snap('extruded-all');
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
