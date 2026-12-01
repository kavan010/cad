import puppeteer from 'puppeteer-core';
// Live agent run against the real model (spends API credit).
//   node scripts/e2e-agent-live.mjs <model> <effort> "<prompt>" [--keep] [--select=face:+Z]
// Prints the activity transcript, final text, token usage and estimated cost; saves screenshots.
const [model = 'claude-haiku-5-5', effort = 'low', prompt = 'Create a 100 x 60 x 3 mm mounting plate with four M3 holes 5 mm from each corner.', ...flags] = process.argv.slice(2);
const OUT = process.env.SHOTS ?? '/tmp';
const TAG = process.env.TAG ?? 'live';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1700', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1700, height: 1000 });
const logs = [];
page.on('console', (m) => { if (['error', 'warn'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const st = (fn, ...a) => page.evaluate(fn, ...a);
await page.goto(`http://localhost:5173/${process.env.DOC ? `?p=${process.env.DOC}` : '?local'}`, { waitUntil: 'load' });
await sleep(800);
if (!process.env.DOC) await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 90000 });
await sleep(800);
// optional setup script (runs scripted tools first, accepted, to give the agent something to edit)
if (process.env.SETUP) {
  const steps = JSON.parse(process.env.SETUP);
  for (const [name, input] of steps) {
    const r = await st((n, i) => window.__cadgod.agent.tool(n, i), name, input);
    if (!r.ok) console.log('setup failed', name, r.error);
  }
  await st(() => window.__cadgod.agent.accept());
  await sleep(500);
}
const sel = flags.find((f) => f.startsWith('--select='))?.slice(9);
if (sel) {
  // select a face of the first body by direction, like a user click
  await st((dir) => {
    const s = window.__cadgod.getState();
    const b = s.regen.bodies[0];
    const d = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] }[dir.split(':')[1]];
    let best = -1, bi = -1;
    b.mesh.faces.forEach((f, i) => { if (f.normal && f.normal[0] * d[0] + f.normal[1] * d[1] + f.normal[2] * d[2] > 0.999) { const k = f.center[0] * d[0] + f.center[1] * d[1] + f.center[2] * d[2]; if (k > best) { best = k; bi = i; } } });
    window.__cadgod.setState({ selection: [{ kind: 'face', body: b.id, index: bi, name: b.mesh.faces[bi].name, point: b.mesh.faces[bi].center }] });
  }, sel);
}
await st((m, e) => window.__cadgod.agent.set({ open: true, model: m, effort: e }), model, effort);
await sleep(600);
const t0 = Date.now();
await page.click('.ai-panel textarea');
await page.keyboard.type(prompt);
await page.keyboard.press('Enter');
// progress while running
let lastN = 0;
for (;;) {
  await sleep(2000);
  const s = await st(() => { const a = window.__cadgod.agent.state(); const m = a.conv?.messages.at(-1); return { running: a.running, status: a.status, n: m?.parts?.length ?? 0, cost: a.conv?.usage.cost ?? 0 }; });
  if (s.n !== lastN) {
    lastN = s.n;
    process.stdout.write(`  … ${Math.round((Date.now() - t0) / 1000)}s ${s.status} (${s.n} parts, ≈$${s.cost.toFixed(3)})\n`);
  }
  if (!s.running) break;
  if (Date.now() - t0 > 15 * 60 * 1000) { await st(() => window.__cadgod.agent.stop()); console.log('TIMEOUT: stopped'); break; }
  if (process.env.CAP && s.cost > Number(process.env.CAP)) { await st(() => window.__cadgod.agent.stop()); console.log(`COST CAP $${process.env.CAP} reached: stopped`); }
}
await sleep(800);
const out = await st(() => {
  const a = window.__cadgod.agent.state();
  const m = a.conv.messages.at(-1);
  const lines = m.parts.map((p) => {
    if (p.kind === 'text') return `TEXT: ${p.text}`;
    if (p.kind === 'thinking') return p.text.trim() ? `NOTE: ${p.text.trim()}` : null;
    if (p.kind === 'tool') return `TOOL ${p.status.toUpperCase()} ${p.name} ${JSON.stringify(p.input ?? {}).slice(0, 220)} => ${(p.status === 'error' ? p.error : p.summary) ?? ''}`;
    if (p.kind === 'web') return `WEB ${p.name} ${p.input.slice(0, 160)} => ${p.summary ?? ''}`;
    if (p.kind === 'plan') return `PLAN ${p.steps.map((s) => `[${s.status}] ${s.text}`).join(' | ')}`;
    if (p.kind === 'notice') return `NOTICE(${p.level}) ${p.text}`;
    return null;
  }).filter(Boolean);
  const s = window.__cadgod.getState();
  return { lines, usage: a.conv.usage, features: s.doc.features.map((f) => `${f.type}:${f.name}`), bodies: s.regen.bodies.map((b) => `${b.name} ${b.bbox[0].map((v) => Math.round(v * 10) / 10)}→${b.bbox[1].map((v) => Math.round(v * 10) / 10)} v=${Math.round(b.volume)}`), docId: s.doc.id, pending: window.__cadgod.agent.hasPending() };
});
console.log(out.lines.join('\n'));
console.log('--- features:', out.features.join(', '));
console.log('--- bodies:\n  ' + out.bodies.join('\n  '));
console.log(`--- ${Math.round((Date.now() - t0) / 1000)} s · usage`, JSON.stringify(out.usage), `· cost ≈ $${(out.usage.cost ?? 0).toFixed(3)} · doc ${out.docId} · pending ${out.pending}`);
await page.evaluate(() => document.querySelector('.ag-review-toggle')?.click());
await sleep(300);
await page.screenshot({ path: `${OUT}/${TAG}-panel.png` });
if (flags.includes('--accept')) await st(() => window.__cadgod.agent.accept());
await sleep(1500);
console.log(logs.length ? logs.slice(0, 20).join('\n') : 'no console errors');
await browser.close();
