import puppeteer from 'puppeteer-core';
// File exchange in the browser: STEP export -> insert STEP, 3MF export, DXF into a sketch.
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (label, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${info ? ' ' + info : ''}`); if (!cond) process.exitCode = 1; };
await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await sleep(400);
const r = await page.evaluate(async () => {
  const F = await import('/src/doc/factory.ts');
  const { addCircle } = await import('/src/sketch/edit.ts');
  const { buildArrangement } = await import('/src/sketch/regions.ts');
  const { curvesFromSketch } = await import('/src/sketch/geom.ts');
  const { commit, scheduleRegen } = await import('/src/state/doc.ts');
  const { kernel } = await import('/src/engine/kernelClient.ts');
  const { insertStep } = await import('/src/state/exchange.ts');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  commit('cyl', (d) => {
    const s = F.makeSketch(d, { kind: 'origin', plane: 'XY' });
    addCircle(s.data, [0, 0], 10);
    d.features.push(s);
    const reg = buildArrangement(curvesFromSketch(s.data)).regions[0];
    d.features.push(F.makeExtrude(d, { profiles: [{ sketch: s.id, curves: reg.curves, holes: reg.holeCurves, pt: reg.pt }], distance: 10 }));
  });
  scheduleRegen();
  await wait(1200);
  const doc = window.__cadgod.getState().doc;
  const step = await kernel().export({ doc, format: 'step', bodies: null });
  const m3 = await kernel().export({ doc, format: '3mf', bodies: null });
  const text = new TextDecoder().decode(step.data);
  await insertStep(new File([text], 'cylinder.step'));
  await wait(1500);
  const s = window.__cadgod.getState();
  return {
    stepBytes: step.data.length,
    m3Head: String.fromCharCode(m3.data[0], m3.data[1]),
    m3Bytes: m3.data.length,
    feats: s.doc.features.map((f) => f.type),
    status: Object.values(s.regen.status).map((x) => x.state),
    vols: s.regen.bodies.map((b) => Math.round(b.volume)),
    names: s.regen.bodies.map((b) => b.name),
  };
});
console.log(JSON.stringify(r));
check('step insert', r.feats.at(-1) === 'import' && r.vols.length === 2 && r.vols[1] === r.vols[0] && r.status.every((x) => x === 'ok'));
check('3mf package', r.m3Head === 'PK' && r.m3Bytes > 1000);
// DXF into an open sketch
const d = await page.evaluate(async () => {
  const { createSketch } = await import('/src/state/sketch.ts');
  const { sketchCommit } = await import('/src/state/sketch.ts');
  const { importDxf } = await import('/src/sketch/dxf.ts');
  createSketch({ kind: 'origin', plane: 'XY' });
  await new Promise((r) => setTimeout(r, 800));
  const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LWPOLYLINE', '90', '4', '70', '1', '10', '30', '20', '0', '10', '50', '20', '0', '10', '50', '20', '20', '10', '30', '20', '20', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  sketchCommit('dxf', (sk) => importDxf(sk, dxf));
  await new Promise((r) => setTimeout(r, 600));
  const s = window.__cadgod.getState();
  const f = s.doc.features.find((x) => x.id === s.sketch.id);
  return { lines: Object.values(f.data.entities).filter((e) => e.type === 'line' && !e.ref).length, ok: s.regen.sketches[s.sketch.id]?.ok };
});
check('dxf into sketch', d.lines === 4 && d.ok, JSON.stringify(d));
console.log('LOGS', logs.filter((l) => !l.includes('React DevTools')).join('\n'));
await browser.close();
