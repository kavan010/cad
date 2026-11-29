// End-to-end smoke test in Firefox: boot, kernel ready, new design, screenshots.
import puppeteer from 'puppeteer-core';
const OUT = process.env.SHOTS;
const url = process.env.URL ?? 'http://localhost:5173/';
const browser = await puppeteer.launch({ browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, args: ['--width=1600', '--height=1000'] });
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on("console", (m) => { if (m.type() !== "timeStamp" && m.type() !== "debug") logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: 'load' });
await new Promise((r) => setTimeout(r, 1500));
await page.screenshot({ path: `${OUT}/01-home.png` });
// new design
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('New design'))?.click());
await page.waitForFunction(() => window.__cadgod && window.__cadgod.getState().kernelState === 'ready', { timeout: 60000 }).catch(() => logs.push('kernel not ready in time'));
await new Promise((r) => setTimeout(r, 1500));
await page.screenshot({ path: `${OUT}/02-workspace.png` });
console.log(logs.join('\n'));
await browser.close();
