import puppeteer from 'puppeteer-core';
// AI agent: tool layer against the real kernel (A), then the full chat loop through the UI
// with the scripted offline model (B): streaming, review, accept / reject, undo, failure
// recovery, interrupt. Run against a freshly started dev server.
const OUT = process.env.SHOTS ?? '/tmp';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1700', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1700, height: 1000 });
const logs = [];
page.on('console', (m) => { if (!['timeStamp', 'debug', 'info', 'log'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (label, cond, info) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${info ? ' ' + info : ''}`); if (!cond) { process.exitCode = 1; fails++; } };
const st = (fn, ...a) => page.evaluate(fn, ...a);
const tool = (name, input) => page.evaluate((n, i) => window.__cadgod.agent.tool(n, i), name, input);
const doc = () => st(() => { const s = window.__cadgod.getState(); return { n: s.doc.features.length, types: s.doc.features.map((f) => f.type), bodies: s.regen?.bodies.map((b) => ({ id: b.id, name: b.name, v: b.volume, bb: b.bbox })) ?? [], past: s.past.map((p) => p.label) }; });

await page.goto('http://localhost:5173/?local', { waitUntil: 'load' });
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 90000 });
await sleep(500);

// ======================= A. tools against the real kernel =======================
console.log('--- A: tools');
let r = await tool('get_document', {});
check('get_document on empty design', r.ok && r.result.features.length === 0, JSON.stringify(r).slice(0, 120));
r = await tool('create_sketch', { plane: 'XY', name: 'Plate outline' });
check('create_sketch XY', r.ok && r.result.frame.normal[2] === 1, JSON.stringify(r.result?.frame));
const sk = r.result.sketch;
r = await tool('sketch_add', { sketch: sk, items: [{ type: 'rect', center: [0, 0], width: 100, height: 60 }] });
check('sketch_add rect → one profile', r.ok && r.result.profiles.length === 1 && Math.abs(r.result.profiles[0].area - 6000) < 1e-6, JSON.stringify(r.result?.profiles));
r = await tool('inspect_sketch', { sketch: sk });
check('inspect_sketch shows dims + solved', r.ok && r.result.solved && r.result.constraints.filter((c) => c.type === 'lineLine').length === 2, `dof=${r.result?.degrees_of_freedom}`);
r = await tool('extrude', { sketch: sk, distance: 3, operation: 'new', name: 'Plate' });
check('extrude plate', r.ok && r.result.bodies.added?.[0]?.volume === 18000, JSON.stringify(r.result?.bodies));
const plate = r.result.feature;
r = await tool('hole', { face: { body: 'Plate', direction: '+Z' }, world_positions: [[-45, -25, 3], [45, -25, 3], [45, 25, 3], [-45, 25, 3]], diameter: 3.4, through_all: true, name: 'M3 holes' });
const holeVol = 18000 - 4 * Math.PI * 1.7 * 1.7 * 3;
let d = await doc();
check('hole: four through holes', r.ok && Math.abs(d.bodies[0].v - holeVol) < 0.5, `${r.summary ?? r.error} vol=${d.bodies[0]?.v}`);
r = await tool('hole', { face: { body: 'Plate', direction: '+Z' }, world_positions: [[300, 300, 3]], diameter: 3, through_all: true });
d = await doc();
check('hole off the body is rejected and rolled back', !r.ok && d.n === 4, `${r.error?.slice(0, 80)} n=${d.n}`);
r = await tool('fillet', { edges: { body: 'Plate', parallel_to: 'Z' }, radius: 40 });
d = await doc();
check('impossible fillet fails with kernel message and is rolled back', !r.ok && /failed|radius|too/i.test(r.error) && d.n === 4, r.error?.slice(0, 100));
r = await tool('fillet', { edges: { body: 'Plate', parallel_to: 'Z' }, radius: 5 });
check('fillet vertical edges R5', r.ok, r.summary ?? r.error);
r = await tool('chamfer', { edges: { body: 'Plate', of_face: { body: 'Plate', direction: '+Z' } }, distance: 0.5 });
check('chamfer top face edges', r.ok, r.summary ?? r.error);
// "make it 5 mm thicker without moving the holes": edit the extrude, holes are through-all
r = await tool('edit_feature', { feature: plate, params: { distance: 8 } });
d = await doc();
check('edit_feature distance 3 → 8 rebuilds downstream', r.ok && Math.abs(d.bodies[0].bb[1][2] - 8) < 1e-6 && !r.result.downstream_failures, `${r.summary ?? r.error} top=${d.bodies[0]?.bb[1][2]}`);
r = await tool('inspect_body', { body: 'Plate', face_type: 'cylinder' });
const holes = r.result?.faces?.filter((f) => Math.abs(f.diameter - 3.4) < 1e-6) ?? [];
check('holes still at the same XY after thickening', holes.length === 4 && holes.every((f) => Math.abs(Math.abs(f.center[0]) - 45) < 1e-6 && Math.abs(Math.abs(f.center[1]) - 25) < 1e-6), JSON.stringify(holes.map((f) => f.center)));
r = await tool('validate_design', {});
check('validate_design ok', r.ok && r.result.ok, JSON.stringify(r.result?.problems ?? r.error));
r = await tool('measure', { a: { body: 'Plate', face: holes[0]?.index ?? 0 } });
check('measure a hole face', r.ok && r.result.properties.some((p) => p.label === 'Diameter' && Math.abs(p.value - 3.4) < 1e-6), r.summary ?? r.error);
r = await tool('shell', { body: 'Plate', remove_faces: [{ body: 'Plate', direction: '+Z' }], thickness: 50 });
d = await doc();
check('impossible shell fails and is rolled back', !r.ok && d.types.filter((t) => t === 'shell').length === 0, r.error?.slice(0, 90));
r = await tool('manufacturing_check', { process: 'fdm' });
check('manufacturing_check fdm runs on real geometry', r.ok && r.result.bodies[0].wall && r.result.bodies[0].wall.min > 0, `${r.summary} wall=${JSON.stringify(r.result?.bodies?.[0]?.wall)}`);
r = await tool('manufacturing_check', { process: 'fdm', min_wall: 10 });
check('wall thickness below threshold is reported', r.ok && r.result.bodies[0].findings.some((f) => f.check === 'wall_thickness'), r.summary);
r = await tool('manufacturing_check', { process: 'cnc' });
check('manufacturing_check cnc runs', r.ok, r.summary ?? r.error);
// a pocket with sharp internal corners for the CNC check
r = await tool('create_sketch', { plane: { face: { body: 'Plate', direction: '+Z' } } });
check('sketch on a face reports face bounds', r.ok && r.result.face_bounds_uv, JSON.stringify(r.result?.face_bounds_uv));
const fsk = r.result.sketch;
r = await tool('sketch_add', { sketch: fsk, items: [{ type: 'rect', center: [0, 0], width: 40, height: 20 }] });
r = await tool('extrude', { sketch: fsk, distance: 4, direction: 'normal', operation: 'cut' });
d = await doc();
check('cut in the wrong direction is rejected with a hint', !r.ok && /direction/i.test(r.error ?? ''), r.error?.slice(0, 90));
r = await tool('extrude', { sketch: fsk, distance: 4, direction: 'reverse', operation: 'cut', name: 'Pocket' });
check('pocket cut (reverse)', r.ok && r.result.bodies.changed?.length === 1, r.summary ?? r.error);
r = await tool('manufacturing_check', { process: 'cnc' });
check('cnc check finds the sharp pocket corners', r.ok && r.result.bodies[0].findings.some((f) => f.check === 'sharp_internal_corners'), JSON.stringify(r.result?.bodies?.[0]?.findings?.map((f) => f.check)));
// library + assembly
r = await tool('search_library', { query: 'nema 17' });
check('search_library nema 17', r.ok && r.result.results[0]?.key === 'builtin:nema17', r.summary);
r = await tool('get_library_part', { key: 'builtin:nema17' });
check('get_library_part has sourced dims and holes', r.ok && r.result.dims.length > 0 && r.result.interfaces_local.mounting_holes?.length === 4, r.summary ?? r.error);
const localMinZ = r.result.local_bounds.min[2];
r = await tool('insert_component', { key: 'builtin:nema17', position: [0, 0, 120], name: 'Motor' });
check('insert_component with world interfaces', r.ok && r.result.interfaces_world.mounting_holes?.length === 4 && Math.abs(r.result.world_bounds.min[2] - (120 + localMinZ)) < 1e-3, `${r.summary ?? r.error} localMinZ=${localMinZ} worldMin=${r.result?.world_bounds?.min}`);
r = await tool('check_interference', {});
check('no interference (motor above plate)', r.ok && r.result.interferences.length === 0, r.summary);
r = await tool('align', { moving: 'Motor', axis: 'Z', moving_side: 'min', target: 'Plate', target_side: 'max', offset: -2 });
r = await tool('check_interference', {});
check('align into the plate → interference detected', r.ok && r.result.interferences.length > 0, r.summary);
r = await tool('align', { moving: 'Motor', axis: 'Z', moving_side: 'min', target: 'Plate', target_side: 'max', offset: 0 });
r = await tool('measure_clearance', { a: ['Motor'], b: ['Plate'] });
check('measure_clearance motor ↔ plate ≈ 0 after flush align', r.ok && r.result.min_clearance < 0.01, r.summary ?? r.error);
r = await tool('transform_component', { component: 'Motor', translate: [0, 0, 10], rotate: { axis: 'Z', angle: 45 } });
r = await tool('get_component', { component: 'Motor' });
check('transform_component moved + rotated', r.ok && Math.abs(r.result.placement.rotation[2] - 45) < 1e-6, JSON.stringify(r.result?.placement));
r = await tool('create_part_model', { name: 'Test display', solids: [{ kind: 'box', size: [60, 40, 3] }], dims: [{ label: 'Outline', value: '60 x 40', status: 'manufacturer' }], sources: [] });
check('create_part_model refuses unsourced "manufacturer" dims', !r.ok && /source/i.test(r.error), r.error?.slice(0, 90));
r = await tool('create_part_model', { name: 'Test display', solids: [{ kind: 'box', size: [60, 40, 3], name: 'PCB', color: '#1f6f3a' }, { kind: 'box', size: [50, 30, 2], at: [5, 5, 3], name: 'Panel' }], holes: [{ at: [2.5, 2.5, 0], diameter: 2.5 }], dims: [{ label: 'Outline', value: '60 x 40', unit: 'mm', status: 'manufacturer', source: 0 }, { label: 'Panel thickness', value: 2, unit: 'mm', status: 'estimated', note: 'not published' }], sources: [{ title: 'Product page', url: 'https://example.com/display' }], position: [100, 0, 0] });
check('create_part_model builds a sourced envelope component', r.ok && r.result.verification === 'estimated' && r.result.interfaces_world.mounting_holes?.length === 1, r.summary ?? r.error);
r = await tool('view_model', { views: ['iso', 'top'] });
check('view_model returns an image', r.ok && r.images === 1, r.summary ?? r.error);
r = await tool('extrude', { sketch: 'nope', distance: 3, operation: 'new' });
check('unknown sketch → helpful error', !r.ok && /No feature "nope"/.test(r.error), r.error?.slice(0, 80));
r = await tool('extrude', { sketch: sk, distance: 'three', operation: 'new' });
check('schema validation rejects bad input', !r.ok && /Invalid input/.test(r.error), r.error);
// create_solid + world-coordinate sketching on a face whose sketch v axis is flipped (-Z)
r = await tool('create_solid', { shape: 'box', min: [200, -10, 5], size: [30, 20, 10], name: 'Block' });
check('create_solid box at the requested place', r.ok && JSON.stringify(r.result.bodies.added?.[0]?.min) === '[200,-10,5]' && JSON.stringify(r.result.bodies.added?.[0]?.max) === '[230,10,15]', JSON.stringify(r.result?.bodies ?? r.error));
r = await tool('create_solid', { shape: 'cylinder', base: [215, -10, 10], diameter: 6, height: 20, axis: 'Y', operation: 'cut', targets: ['Block'] });
let bv = (await doc()).bodies.find((b) => b.name === 'Block')?.v;
check('create_solid cylinder along +Y cuts through the block', r.ok && Math.abs(bv - (6000 - Math.PI * 9 * 20)) < 0.5, `${r.summary ?? r.error} vol=${bv}`);
r = await tool('create_solid', { shape: 'cylinder', base: [190, 0, 10], diameter: 4, height: 50, axis: 'X', operation: 'cut', targets: ['Block'] });
bv = (await doc()).bodies.find((b) => b.name === 'Block')?.v;
// two crossing bores (r=3 along Y, r=2 along X): the overlap (≈69.9 mm³ by numeric integration) is removed only once
let ov = 0; for (let i = 0; i < 2000; i++) { const x = (i + 0.5) * (2 / 2000); ov += Math.sqrt(4 - x * x) * Math.sqrt(9 - x * x) * (2 / 2000); } ov *= 8;
check('create_solid cylinder along +X cuts through', r.ok && Math.abs(bv - (6000 - Math.PI * 9 * 20 - Math.PI * 4 * 30 + ov)) < 1, `${r.summary ?? r.error} vol=${bv} expected=${(6000 - Math.PI * 9 * 20 - Math.PI * 4 * 30 + ov).toFixed(2)}`);
r = await tool('create_sketch', { plane: { face: { body: 'Block', direction: '-Z' } }, name: 'Block bottom' });
check('bottom-face sketch frame has flipped v', r.ok && r.result.frame.v[1] === -1, JSON.stringify(r.result?.frame));
r = await tool('sketch_add', { sketch: 'Block bottom', coordinates: 'world', items: [{ type: 'circle', center: [205, 5, 5], diameter: 3 }] });
check('sketch_add with world coordinates', r.ok, r.summary ?? r.error);
r = await tool('extrude', { sketch: 'Block bottom', distance: 4, operation: 'cut' });
check('cut from a face sketch defaults into the material', r.ok, r.summary ?? r.error);
r = await tool('inspect_body', { body: 'Block', face_type: 'cylinder' });
const h3 = r.result?.faces?.find((f) => Math.abs(f.diameter - 3) < 1e-6);
check('world-placed hole lands at the world position', h3 && Math.abs(h3.center[0] - 205) < 1e-3 && Math.abs(h3.center[1] - 5) < 1e-3 && Math.abs(h3.center[2] - 7) < 1e-3, JSON.stringify(h3?.center));
r = await tool('sketch_add', { sketch: 'Block bottom', items: [{ type: 'rect', corners: [[0, 0], [10, 5]] }] });
check('rect from two corners (sketch coordinates)', r.ok, r.summary ?? r.error);
// review: the change set
let cs = await st(() => window.__cadgod.agent.changeSet());
check('change set lists added features', cs && cs.features.added.length >= 8 && cs.components.some((c) => c.what === 'inserted'), JSON.stringify(cs?.features.added.map((f) => f.type)));
const vd = await st(() => { const v = window.__cadgod.getState().aiDiff; return v && { a: v.added.length, c: v.changed.length }; });
check('viewport diff overlay populated', vd && vd.a >= 1, JSON.stringify(vd));
await page.screenshot({ path: `${OUT}/agent-tools.png` });
await st(() => window.__cadgod.agent.reject());
await sleep(1500);
d = await doc();
check('reject restores the empty design with clean history', d.n === 0 && d.past.length === 0, JSON.stringify({ n: d.n, past: d.past }));
// accept → one undo step
await tool('create_sketch', { plane: 'XY' });
const sk2 = (await st(() => window.__cadgod.getState().doc.features[0].id));
await tool('sketch_add', { sketch: sk2, items: [{ type: 'circle', center: [0, 0], diameter: 30 }] });
await tool('extrude', { sketch: sk2, distance: 10, operation: 'new' });
await st(() => window.__cadgod.agent.accept());
await sleep(300);
d = await doc();
check('accept squashes into one undo step', d.past.length === 1 && /^AI: /.test(d.past[0]), JSON.stringify(d.past));
await st(() => window.__cadgod.run('edit.undo'));
await sleep(1200);
d = await doc();
check('one Ctrl+Z undoes all accepted AI changes', d.n === 0, `n=${d.n}`);
await st(() => window.__cadgod.run('edit.redo'));
await sleep(1200);

// ======================= B. the chat loop through the UI (scripted model) =======================
console.log('--- B: chat UI');
await st(() => window.__cadgod.run('file.home')).catch(() => {});
await sleep(800);
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready' && window.__cadgod.getState().doc?.features.length === 0, { timeout: 30000 });
await sleep(400);
await page.evaluate(() => document.querySelector('.ag-toggle')?.click());
await page.waitForSelector('.ai-panel textarea', { timeout: 5000 });
check('panel opens from the top-bar button', true);
const layout = await st(() => { const p = document.querySelector('.ai-panel').getBoundingClientRect(); const v = document.querySelector('.viewport').getBoundingClientRect(); const pr = document.querySelector('.right').getBoundingClientRect(); return { panelLeft: p.left, panelW: p.width, viewRight: v.right, propsRight: pr.right, winW: innerWidth }; });
check('panel sits on the right, does not cover the viewport', layout.panelLeft >= layout.viewRight - 1 && layout.panelLeft >= layout.propsRight - 1 && Math.abs(layout.panelLeft + layout.panelW - layout.winW) < 2, JSON.stringify(layout));
await st(() => window.__cadgod.agent.set({ model: 'mock' }));
const typeAndSend = async (text) => {
  await page.click('.ai-panel textarea');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
};
await typeAndSend('test: plate');
await sleep(300);
const runningSeen = await st(() => window.__cadgod.agent.state().running);
check('agent shows running state', runningSeen);
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 60000 });
await sleep(400);
const ui = await st(() => ({
  tools: [...document.querySelectorAll('.ag-tool')].map((t) => t.className.replace('ag-tool ', '') + ':' + t.querySelector('.ag-tool-label')?.textContent),
  plan: document.querySelectorAll('.ag-plan-step').length,
  review: document.querySelector('.ag-review-count')?.textContent,
  badge: !!document.querySelector('.ag-badge'),
  text: document.querySelector('.ag-assistant .md')?.textContent,
}));
check('tool activity rendered and all done', ui.tools.length >= 6 && ui.tools.every((t) => t.startsWith('done')), JSON.stringify(ui.tools));
check('plan checklist rendered', ui.plan === 4, String(ui.plan));
check('review bar shows pending changes', /added/.test(ui.review ?? ''), ui.review);
check('viewport accept/reject badge shown', ui.badge);
d = await doc();
check('plate with holes built through the chat', d.bodies.length === 1 && Math.abs(d.bodies[0].v - holeVol) < 0.5, `vol=${d.bodies[0]?.v}`);
await page.evaluate(() => document.querySelector('.ag-review-toggle')?.click());
await sleep(200);
await page.screenshot({ path: `${OUT}/agent-chat.png` });
const rows = await st(() => document.querySelectorAll('.ag-rv-row').length);
check('review lists the changes', rows >= 4, String(rows));
// thicker: modify an existing extrude (pending changes accumulate)
await typeAndSend('test: thicker');
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 60000 });
d = await doc();
check('follow-up edit applied (8 mm)', Math.abs(d.bodies[0].bb[1][2] - 8) < 1e-6, String(d.bodies[0]?.bb[1][2]));
// failing step + recovery
await typeAndSend('test: fail');
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 60000 });
const failUi = await st(() => [...document.querySelectorAll('.ag-assistant')].pop().querySelectorAll('.ag-tool').length && [...[...document.querySelectorAll('.ag-assistant')].pop().querySelectorAll('.ag-tool')].map((t) => t.className.replace('ag-tool ', '')));
d = await doc();
check('failed operation shown as error, then recovered', JSON.stringify(failUi) === JSON.stringify(['error', 'done']) && d.types.filter((t) => t === 'fillet').length === 1, JSON.stringify(failUi));
// accept via the panel button
await page.evaluate(() => [...document.querySelectorAll('.ag-review .ag-btn')].find((b) => b.textContent === 'Accept')?.click());
await sleep(400);
d = await doc();
check('Accept button: one undo step, review cleared', d.past.length === 1 && !(await st(() => !!document.querySelector('.ag-review'))), JSON.stringify(d.past));
// component insert + reject via the badge
await typeAndSend('test: component');
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 60000 });
d = await doc();
check('component inserted by the agent', d.types.includes('component'), JSON.stringify(d.types));
await page.evaluate(() => [...document.querySelectorAll('.ag-badge .ag-btn')].find((b) => b.textContent === 'Reject')?.click());
await sleep(1200);
d = await doc();
check('Reject (badge) removes only the new changes', !d.types.includes('component') && d.types.includes('fillet') && d.past.length === 1, JSON.stringify({ t: d.types, past: d.past }));
// view_model image in chat
await typeAndSend('test: view');
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 60000 });
check('rendered view shown in the chat', await st(() => !!document.querySelector('.ag-tool-img img')));
// interrupt a long run
await typeAndSend('test: slow');
await sleep(1500);
await page.evaluate(() => document.querySelector('.ag-send.stop')?.click());
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 20000 });
const stopped = await st(() => !!document.querySelector('.ag-stopped'));
const last = await st(() => { const c = window.__cadgod.agent.state().conv; return c.api[c.api.length - 1].role; });
check('Stop interrupts the run and leaves a valid transcript', stopped && (last === 'user'), `stopped=${stopped} last=${last}`);
// user edits meanwhile + reject keeps them
await typeAndSend('test: plate');
await page.waitForFunction(() => !window.__cadgod.agent.state().running, { timeout: 60000 });
const before = (await doc()).n;
// the user renames the design while the AI changes are pending (their own undoable edit)
await page.click('.doc-title .name');
await sleep(150);
await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
await page.keyboard.type('User renamed');
await page.keyboard.press('Enter');
await sleep(300);
await page.evaluate(() => [...document.querySelectorAll('.ag-review .ag-btn')].find((b) => b.textContent === 'Reject')?.click());
await sleep(1200);
d = await doc();
const nm = await st(() => window.__cadgod.getState().doc.name);
check('reject reverts only the AI changes and keeps the user edit', d.types.filter((t) => t === 'extrude').length === 1 && before > d.n && nm === 'User renamed', JSON.stringify({ t: d.types, nm, past: d.past }));
// checkpoint restore
const ck = await st(() => window.__cadgod.agent.state().conv.messages.find((m) => m.kind === 'user')?.checkpoint);
await st((id) => window.__cadgod.agent.restoreCheckpoint(id), ck);
await sleep(1500);
d = await doc();
check('restore checkpoint → design before the first message', d.n === 0, `n=${d.n}`);
await st(() => window.__cadgod.run('edit.undo'));
await sleep(1200);
d = await doc();
check('checkpoint restore is undoable', d.n > 0, `n=${d.n}`);
// persistence: reload, the chat is still there
await sleep(1500);
const convId = await st(() => window.__cadgod.agent.state().conv.id);
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__cadgod?.getState().kernelState === 'ready', { timeout: 90000 });
await sleep(1500);
const restored = await st(() => ({ open: !!document.querySelector('.ai-panel'), id: window.__cadgod.agent.state().conv?.id, msgs: document.querySelectorAll('.ag-user').length }));
check('chat history persists across reloads', restored.open && restored.id === convId && restored.msgs >= 5, JSON.stringify(restored));
await page.screenshot({ path: `${OUT}/agent-reload.png` });
console.log(logs.length ? logs.join('\n') : 'no console errors');
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
await browser.close();
