import puppeteer from 'puppeteer-core';
const OUT = process.env.SHOTS;
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[error] ${m.text()}`); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const G = (fn, ...a) => page.evaluate(fn, ...a);
await page.goto('http://localhost:5173/', { waitUntil: 'load' });
await sleep(1500);
console.log('home shows', await G(() => document.querySelector('.home-titlerow h1')?.textContent));
await G(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 60000 });
const id = await G(async () => {
  const sk = await import('/src/state/sketch.ts'); const edit = await import('/src/sketch/edit.ts');
  const fe = await import('/src/state/feature.ts'); const { arrangementOf } = await import('/src/state/regions.ts');
  const { getState, setState } = window.__cadgod;
  (await import('/src/state/model.ts')).renameDocument('Cloud E2E bracket');
  sk.createSketch({ kind: 'origin', plane: 'XY' });
  sk.sketchCommit('c', (d) => { edit.addCircle(d, [0, 0], 15); edit.addCircle(d, [0, 0], 6); });
  sk.finishSketch();
  const f = getState().doc.features[0]; const r = arrangementOf(f.data).regions.find((x) => x.holes.length);
  setState({ selection: [{ kind: 'profile', sketch: f.id, region: r.index, point: r.pt }] });
  fe.startFeature('extrude'); await new Promise((res) => setTimeout(res, 900)); fe.okFeature();
  return getState().doc.id;
});
await sleep(1500);
await G(() => window.__cadgod.vp.setView('iso'));
await sleep(3500);
console.log('url', await G(() => location.search), 'save:', await G(() => document.querySelector('.save-state')?.textContent));
// back to home via the brand button
await G(() => document.querySelector('.brand-btn')?.click());
await sleep(2500);
console.log('cards', await G(() => [...document.querySelectorAll('.doc-card .n')].map((e) => e.textContent).join(' | ')));
console.log('resume', await G(() => document.querySelector('.resume')?.textContent));
await page.screenshot({ path: `${OUT}/home-cloud.png` });
// open via share link in a fresh page (no local storage of that id needed: cloud)
const p2 = await browser.newPage();
await p2.setViewport({ width: 1600, height: 1000 });
await p2.goto(`http://localhost:5173/?p=${id}`, { waitUntil: 'load' });
await p2.waitForFunction(() => window.__cadgod?.getState().regen?.bodies.length > 0, { timeout: 60000 }).catch(() => logs.push('share link did not load bodies'));
console.log('shared open', await p2.evaluate(() => { const s = window.__cadgod.getState(); return s.doc.name + ' vol=' + Math.round(s.regen.bodies[0].volume); }));
// light theme home
await G(() => window.__cadgod?.setState?.({}));
await page.evaluate(() => document.querySelector('.home-bar .icon-btn')?.click());
await sleep(500);
await page.screenshot({ path: `${OUT}/home-light.png` });
// cleanup
await fetch(`http://localhost:5173/api/projects/${id}`, { method: 'DELETE' });
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
