import puppeteer from 'puppeteer-core';
const OUT = process.env.SHOTS;
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack ?? ''}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const G = (fn, ...a) => page.evaluate(fn, ...a);
const skPage = (u, v) => G((u, v) => { const vp = window.__cadgod.vp; const s = window.__cadgod.getState(); const fr = s.regen?.sketches[s.sketch.id]?.frame; const w = [0,1,2].map((i) => fr.o[i] + fr.x[i] * u + fr.y[i] * v); const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(w[0], w[1], w[2])); return [r.left + q.x, r.top + q.y]; }, u, v);
const click = async (u, v, opts) => { const xy = await skPage(u, v); await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(50); await page.mouse.click(xy[0], xy[1], opts); await sleep(160); };
const move = async (u, v) => { const xy = await skPage(u, v); await page.mouse.move(xy[0], xy[1], { steps: 5 }); await sleep(120); };
const key = async (k) => { await page.keyboard.press(k); await sleep(160); };
const typeIn = async (t) => { await page.keyboard.type(t, { delay: 25 }); await sleep(100); };
const tool = (id) => G(async (id) => (await import('/src/state/sketch.ts')).setSketchTool(id), id);
const info = () => G(() => { const s = window.__cadgod.getState(); const d = s.doc.features.find((f) => f.id === s.sketch?.id)?.data; const E = Object.values(d.entities).filter((e) => !['o','ax','ay','axe','aye'].includes(e.id)); const k = (t) => E.filter((e) => e.type === t).length; return { ok: s.sketch.analysis.ok, dof: s.sketch.analysis.dof, lines: k('line'), circles: k('circle'), arcs: k('arc'), points: E.filter((e) => e.type === 'point' && !e.owner).length, cons: Object.values(d.constraints).map((c) => c.type + (c.value !== undefined ? '=' + (c.type === 'angle' ? (c.value * 180 / Math.PI).toFixed(1) : c.value.toFixed(2)) : '') + (c.driving === false ? '(driven)' : '')), construction: E.filter((e) => e.construction).length, refs: E.filter((e) => e.ref).length }; });

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await G(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
// a block first (for projection later)
await G(async () => {
  const sk = await import('/src/state/sketch.ts'); const edit = await import('/src/sketch/edit.ts');
  sk.createSketch({ kind: 'origin', plane: 'XY' });
  sk.sketchCommit('r', (d) => { const a = edit.addLine(d,[60,0],[90,0]), b = edit.addLine(d,[90,0],[90,20]), c = edit.addLine(d,[90,20],[60,20]), e = edit.addLine(d,[60,20],[60,0]); [[a,b],[b,c],[c,e],[e,a]].forEach(([x,y]) => edit.addConstraint(d,'coincident',[x.p2,y.p1])); });
  sk.finishSketch();
  const { getState, setState } = window.__cadgod; const { arrangementOf } = await import('/src/state/regions.ts');
  const f = getState().doc.features[0]; const r = arrangementOf(f.data).regions[0];
  setState({ selection: [{ kind: 'profile', sketch: f.id, region: r.index, point: r.pt }] });
  const fe = await import('/src/state/feature.ts'); fe.startFeature('extrude');
});
await sleep(1000);
await G(async () => (await import('/src/state/feature.ts')).okFeature());
await sleep(1200);
await G(async () => (await import('/src/state/sketch.ts')).createSketch({ kind: 'origin', plane: 'XY' }));
await sleep(900);
await G(() => { const vp = window.__cadgod.vp; const V = vp.cam.target.constructor; vp.cam.target.copy(new V(35, 15, 0)); vp.cam.distance = 260; vp.cam.update(); vp.requestRender(); });
await sleep(400);
// two lines at an angle + angle dimension
await tool('line'); await click(0, 0); await click(25, 0); await key('Escape'); await key('Escape');
await tool('line'); await click(0, 0); await click(18, 14); await key('Escape'); await key('Escape');
await tool('dimension'); await click(15, 0.0); await click(12, 9.33); await click(14, 4);
await page.waitForSelector('.dim-editor', { timeout: 3000 }).catch(() => logs.push('no angle editor'));
await typeIn('30'); await key('Enter'); await sleep(300);
console.log('angle', JSON.stringify((await info()).cons));
// circle + diameter dimension
await tool('circle'); await click(40, 30); await click(45, 30);
await tool('dimension'); await click(45, 30); await click(50, 38);
await page.waitForSelector('.dim-editor', { timeout: 3000 }).catch(() => logs.push('no diameter editor'));
await typeIn('12'); await key('Enter'); await sleep(300);
console.log('diameter', JSON.stringify((await info()).cons.filter((c) => c.startsWith('diameter'))));
// 3-point circle and center-point arc
await tool('circle3'); await click(0, 30); await click(10, 40); await click(20, 30);
await tool('arc'); await click(0, -20); await click(8, -20); await move(5, -14); await move(0, -12); await click(-8, -20);
console.log('circle3+arc', JSON.stringify(await info()));
// construction toggle on the 3-point circle
await tool('select'); await click(10, 40);
await key('x');
console.log('construction', (await info()).construction);
// mirror the diameter circle about the Y axis
await key('Escape');
await tool('select'); await click(46, 30);
await tool('mirror'); await click(0, 20);
console.log('mirror', JSON.stringify(await info()));
// circular pattern of the mirrored circle about the origin
await tool('select'); await click(-46, 30);
await tool('pattern'); await click(0, 0);
await page.keyboard.press('4'); await sleep(150); await key('Enter');
await sleep(300);
console.log('pattern', JSON.stringify(await info()));
// extend the 25mm horizontal line to the block's projected edge? first project the block's left face
await tool('project'); 
const face = await G(() => { const vp = window.__cadgod.vp; const b = window.__cadgod.getState().regen.bodies[0]; const f = b.mesh.faces.find((x) => x.normal && x.normal[0] < -0.9); const r = vp.canvas.getBoundingClientRect(); const V = vp.cam.target.constructor; const q = vp.cam.project(new V(...f.center)); return [r.left + q.x, r.top + q.y]; });
await page.mouse.move(face[0], face[1], { steps: 4 }); await sleep(150); await page.mouse.click(face[0], face[1]); await sleep(400);
console.log('projected refs', (await info()).refs);
await tool('extend'); await move(24, 0); await click(24, 0);
console.log('extend', JSON.stringify(await G(() => { const s = window.__cadgod.getState(); const d = s.doc.features.find((f) => f.id === s.sketch.id).data; return Object.values(d.entities).filter((e) => e.type === 'line' && !e.ref).map((l) => [d.entities[l.p1].x.toFixed(1), d.entities[l.p2].x.toFixed(1)]); })));
// sketch chamfer on a fresh rectangle corner
await tool('rect'); await click(-40, 0); await click(-20, 15);
await tool('chamfer'); await move(-20, 15); await page.keyboard.press('3'); await sleep(150); await key('Enter');
console.log('chamfer', JSON.stringify(await info()));
await tool('select'); await key('Escape');
await page.screenshot({ path: `${OUT}/s1-tools2.png` });
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
