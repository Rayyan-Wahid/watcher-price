/* Generality check: same extension, same picker, on a public site nobody here built.
   books.toscrape.com is a public demo bookstore (static HTML, GBP prices in <p class="price_color">).
   Proves the picker/locator/extractor are not tied to the local fixture:
   hover -> tooltip -> click -> watch saved -> background re-check reads the same price, no false change. */
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(__dirname, '..');
const TARGET = process.env.TARGET_URL || 'http://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html';
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = path.join(__dirname, '.browsers', 'chrome');
  if (fs.existsSync(root)) {
    for (const dir of fs.readdirSync(root)) {
      const p = path.join(root, dir, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (name, cond, detail) => {
  if (cond) console.log(`  PASS  ${name}`);
  else { failures.push(name); console.log(`  FAIL  ${name}${detail !== undefined ? '  ->  ' + JSON.stringify(detail) : ''}`); }
};

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-real-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: findChrome(), headless: false, viewport: { width: 1200, height: 860 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check']
});
const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => null);
if (!sw) { console.error('no service worker'); await context.close(); process.exit(2); }

try {
  console.log('Real site:', TARGET);
  const page = await context.newPage();
  const resp = await page.goto(TARGET, { waitUntil: 'domcontentloaded', timeout: 40000 });
  console.log('  HTTP', resp && resp.status(), '· title:', await page.title());
  await page.bringToFront();
  await sleep(500);

  const tabId = await sw.evaluate(async (u) => { const ts = await chrome.tabs.query({}); const t = ts.find((x) => x.url === u || (x.url || '').startsWith(u.split('?')[0].slice(0, 60))); return t ? t.id : null; }, page.url());
  if (tabId == null) throw new Error('page tab not found');
  await sw.evaluate(async (id) => { await chrome.scripting.executeScript({ target: { tabId: id }, files: ['price-core.js', 'picker.js'] }); }, tabId);
  await page.waitForSelector('#__watcher_pick_layer', { timeout: 5000 });

  const priceEl = page.locator('.price_color').first();
  const box = await priceEl.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.waitForFunction(() => (document.getElementById('__watcher_pick_tip') || {}).textContent?.startsWith('Watch '), null, { timeout: 4000 });
  const tip = await page.locator('#__watcher_pick_tip').textContent();
  const pageText = (await priceEl.innerText()).trim();
  console.log('  Page shows:', JSON.stringify(pageText), '· tooltip:', JSON.stringify(tip));
  check('picker recognises the real site price and currency', tip === 'Watch £51.77', tip);
  await page.mouse.click(x, y);

  let watches = [];
  for (let i = 0; i < 80; i++) {
    watches = await sw.evaluate(async () => (await chrome.storage.local.get('watches')).watches || []);
    if (watches.length) break;
    await sleep(150);
  }
  check('watch saved from the real page: 51.77 GBP', watches.length === 1 && watches[0].value === 51.77 && watches[0].currency === 'GBP', watches.map((w) => ({ v: w.value, c: w.currency, loc: w.locator.candidates })));
  check('watch URL is the real product page', watches[0] && watches[0].host === new URL(page.url()).host && watches[0].title.length > 0, watches[0] && { host: watches[0].host, title: watches[0].title });
  console.log('  Locator candidates:', JSON.stringify(watches[0] && watches[0].locator.candidates));

  // Background re-check from the extension's own popup page (the same message path the alarm and popup use)
  const before = watches[0].lastCheckedAt;
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  await popup.bringToFront();
  await popup.waitForSelector('.watch');
  check('popup shows the real-site price', (await popup.locator('.w-price').textContent()).includes('51.77'), await popup.locator('.w-price').textContent());
  await popup.click('#checkAll');
  let w = null;
  for (let i = 0; i < 150; i++) {
    const xs = await sw.evaluate(async () => (await chrome.storage.local.get('watches')).watches || []);
    if (xs[0] && xs[0].lastCheckedAt > before) { w = xs[0]; break; }
    await sleep(200);
  }
  check('background checker loaded the real page and read the price again', !!w && w.status === 'ok' && w.value === 51.77, w && { status: w.status, value: w.value, lastError: w.lastError });
  check('no false change on the real site', !!w && w.lastChange === null && w.history.length === 1, w && { lastChange: w.lastChange, history: w.history });
} catch (e) {
  failures.push('exception: ' + ((e && e.message) || e));
  console.error('Real-site check aborted:', (e && e.message) || e);
  for (const p of context.pages()) { try { if (p.url().includes('toscrape')) await p.screenshot({ path: path.join(__dirname, 'failure-real.png') }); } catch {} }
} finally {
  await context.close().catch(() => {});
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
console.log(failures.length ? `\n${failures.length} failed: ${failures.join(' | ')}` : '\nAll real-site checks passed');
process.exit(failures.length ? 1 : 0);
