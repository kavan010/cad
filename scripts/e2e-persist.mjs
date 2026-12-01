import puppeteer from 'puppeteer-core';
const OUT = process.env.SHOTS;
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const G = (fn, ...a) => page.evaluate(fn, ...a);
await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await G(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
await G(async () => {
  const sk = await import('/src/state/sketch.ts');
  const edit = await import('/src/sketch/edit.ts');
  sk.createSketch({ kind: 'origin', plane: 'XY' });
  sk.sketchCommit('shape', (d) => { edit.addCircle(d, [0, 0], 20); edit.addCircle(d, [0, 0], 8); });
  sk.finishSketch();
});
await sleep(600);
await G(async () => { const { getState, setState } = window.__cadgod; const f = getState().doc.features[0]; const { arrangementOf } = await import('/src/state/regions.ts'); const r = arrangementOf(f.data).regions.find((x) => x.holes.length); setState({ selection: [{ kind: 'profile', sketch: f.id, region: r.index, point: r.pt }] }); (await import('/src/state/feature.ts')).startFeature('extrude'); });
await sleep(900);
await G(async () => (await import('/src/state/feature.ts')).okFeature());
await sleep(1200);
// rename + inch units
await G(async () => { const m = await import('/src/state/model.ts'); m.renameDocument('Washer test'); m.setUnits('in'); });
await sleep(400);
await G(() => window.__cadgod.vp.setView('iso')); await sleep(900);
const unitsText = await G(() => [...document.querySelectorAll('.kv')].map((e) => e.textContent).join(' | '));
console.log('panel (in):', unitsText.slice(0, 160));
await G(async () => (await import('/src/state/doc.ts')).saveNow());
await sleep(500);
// reload: the last design is restored and regenerated
const designUrl = page.url();
console.log('design url', designUrl.replace(/^.*\?/, '?'));
await page.goto(designUrl, { waitUntil: 'load' });
await page.waitForFunction(() => window.__cadgod?.getState().regen?.bodies.length > 0, { timeout: 60000 }).catch(() => logs.push('no bodies after reload'));
await sleep(800);
console.log('restored:', JSON.stringify(await G(() => { const s = window.__cadgod.getState(); return { name: s.doc?.name, units: s.doc?.units, bodies: s.regen?.bodies.map((b) => Math.round(b.volume)) }; })));
// home screen with thumbnail
await G(() => window.__cadgod.setState({ showHome: true }));
await sleep(800);
await page.screenshot({ path: `${OUT}/p1-home-recent.png` });
console.log('cards:', await G(() => [...document.querySelectorAll('.doc-card .n')].map((e) => e.textContent).join(', ')), 'thumbs:', await G(() => document.querySelectorAll('.doc-card img').length));
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
