/* End-to-end proof for Watcher — Price.
   Runs a local mutable product page in a real browser with the unpacked extension loaded:
   picker (Esc, non-price click, split-price click) -> saved watch -> popup -> drop -> same -> rise -> missing -> recover -> remove.
   Usage: node e2e.mjs   (CHROME_PATH env var overrides the browser binary) */
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import '../price-core.js';

const { formatPrice } = globalThis.WatcherPrice;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(__dirname, '..');
// Branded Chrome 137+ ignores --load-extension, so prefer a Chrome for Testing build
// installed by @puppeteer/browsers into test/.browsers (see README).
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
const CHROME = findChrome();
const HEADLESS = process.env.HEADLESS === '1';

/* ------------------------------------------------------------- test store */
const state = { cur: '$', amount: '249.00', hidePrice: false };

function productHtml() {
  const price = state.hidePrice
    ? ''
    : `<span class="price" id="product-price" data-testid="price" style="font-size:34px;font-weight:700"><span class="currency">${state.cur}</span><span class="amount">${state.amount}</span></span>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Test Shirt — Red · Demo Store</title></head>
<body style="font-family:system-ui;padding:48px;max-width:660px;margin:0 auto;color:#0f172a">
  <h1 id="heading" style="margin:0 0 8px">Test Shirt — Red</h1>
  <p style="color:#64748b;margin:0 0 24px">Soft cotton, regular fit.</p>
  <div class="buy" style="display:flex;gap:16px;align-items:center;padding:16px 0;border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0">
    ${price}
    <button id="add" style="padding:9px 16px;font:inherit">Add to cart</button>
  </div>
  <p id="note" style="margin-top:20px">Free shipping on every order.</p>
  <a id="link" href="/other">Size guide</a>
</body></html>`;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/product') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(productHtml());
  } else if (u.pathname === '/other') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Other page</title><h1>You navigated away</h1>');
  } else {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const productUrl = base + '/product';

/* ---------------------------------------------------------------- harness */
const failures = [];
let passed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail !== undefined ? '  ->  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeout = 20000, interval = 150, label = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label} (last: ${last && last.message ? last.message : JSON.stringify(last)})`);
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-e2e-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: CHROME,
  headless: HEADLESS,
  viewport: { width: 1100, height: 820 },
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,msEdgeTranslate'
  ]
});

let extSW = context.serviceWorkers()[0];
if (!extSW) extSW = await context.waitForEvent('serviceworker', { timeout: 20000 }).catch(() => null);
if (!extSW) {
  console.error('No extension service worker appeared. The browser likely ignored --load-extension (branded Chrome 137+).');
  await context.close(); server.close(); process.exit(2);
}
const extId = new URL(extSW.url()).host;
console.log(`Extension id ${extId} · browser ${context.browser()?.version() || ''}`);

async function swEval(fn, arg) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const workers = context.serviceWorkers();
    const w = workers[workers.length - 1] || (await context.waitForEvent('serviceworker', { timeout: 5000 }).catch(() => null));
    if (!w) { lastErr = new Error('no service worker'); await sleep(300); continue; }
    try { return await w.evaluate(fn, arg); } catch (e) { lastErr = e; await sleep(300); }
  }
  throw lastErr;
}

async function installNotifSpy() {
  await swEval(() => {
    if (self.__notifSpyInstalled) return;
    self.__notifSpyInstalled = true;
    const orig = chrome.notifications.create.bind(chrome.notifications);
    chrome.notifications.create = function (id, opts, cb) {
      try {
        chrome.storage.session.get('__notifCalls').then((o) => {
          const calls = Array.isArray(o.__notifCalls) ? o.__notifCalls : [];
          calls.push({ id, title: opts && opts.title, message: opts && opts.message, contextMessage: opts && opts.contextMessage });
          return chrome.storage.session.set({ __notifCalls: calls });
        }).catch(() => {});
      } catch (e) { /* ignore */ }
      return cb ? orig(id, opts, cb) : orig(id, opts);
    };
  });
}
const getNotifCalls = () => swEval(async () => (await chrome.storage.session.get('__notifCalls')).__notifCalls || []);
const getWatches = () => swEval(async () => (await chrome.storage.local.get('watches')).watches || []);
const getAllNotifs = () => swEval(() => new Promise((r) => chrome.notifications.getAll((ids) => r(ids || {}))));

const product = await context.newPage();
await product.goto(productUrl);
await product.bringToFront();

async function injectPicker() {
  const tabId = await swEval(async (url) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === url);
    return t ? t.id : null;
  }, productUrl);
  if (tabId == null) throw new Error('product tab not found via chrome.tabs.query');
  await swEval(async (id) => {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['price-core.js', 'picker.js'] });
  }, tabId);
  await product.bringToFront();
  await product.waitForSelector('#__watcher_pick_layer', { state: 'attached', timeout: 5000 });
  return tabId;
}

try {
  /* ------------------------------------------------------------- 1. picker */
  console.log('\nPicker');
  await injectPicker();
  check('banner explains the mode', (await product.locator('#__watcher_pick_banner').textContent()).includes('Click the price'));
  check('no watch exists before picking', (await getWatches()).length === 0);

  // Esc cancels and cleans up
  await product.keyboard.press('Escape');
  await waitFor(async () => (await product.locator('#__watcher_pick_layer').count()) === 0, { label: 'picker layer removed after Esc' });
  check('Esc closes the picker', true);
  await waitFor(async () => ((await product.locator('#__watcher_pick_toast').textContent().catch(() => '')) || '').includes('cancelled'), { label: 'cancel toast' });
  check('Esc shows a cancel toast', true);

  // Clicking a non-price element is swallowed (no navigation, no save) and the picker stays on
  await injectPicker();
  const h1 = await product.locator('#heading').boundingBox();
  await product.mouse.move(h1.x + h1.width / 2, h1.y + h1.height / 2);
  await waitFor(async () => ((await product.locator('#__watcher_pick_tip').textContent().catch(() => '')) || '').includes('No price here'), { label: 'no-price tooltip' });
  check('non-price hover says there is no price', true);
  await product.mouse.click(h1.x + h1.width / 2, h1.y + h1.height / 2);
  await waitFor(async () => ((await product.locator('#__watcher_pick_toast').textContent().catch(() => '')) || '').includes('not a price'), { label: 'not-a-price toast' });
  check('clicking a non-price element warns instead of saving', true);
  check('non-price click does not navigate', product.url() === productUrl, product.url());
  check('picker stays active after a non-price click', (await product.locator('#__watcher_pick_layer').count()) === 1);
  check('no watch saved by non-price click', (await getWatches()).length === 0);

  // Hover the price (the currency and the number are two sibling spans)
  const amountBox = await product.locator('#product-price .amount').boundingBox();
  const px = amountBox.x + amountBox.width / 2;
  const py = amountBox.y + amountBox.height / 2;
  await product.mouse.move(px, py);
  await waitFor(async () => ((await product.locator('#__watcher_pick_tip').textContent().catch(() => '')) || '').includes('Watch'), { label: 'price tooltip' });
  const tipText = await product.locator('#__watcher_pick_tip').textContent();
  const expectedPhrase = formatPrice(249, 'USD');
  check('tooltip previews the parsed price with currency', tipText === 'Watch ' + expectedPhrase, tipText);
  await product.mouse.click(px, py);

  const saved = await waitFor(async () => { const w = await getWatches(); return w.length === 1 ? w[0] : null; }, { label: 'watch saved' });
  check('one watch is stored', saved.value === 249 && saved.currency === 'USD', { value: saved.value, currency: saved.currency });
  check('watch points at the page URL and title', saved.url === productUrl && saved.title.includes('Test Shirt'), { url: saved.url, title: saved.title });
  check('locator prefers the stable id', saved.locator.candidates[0] === '#product-price', saved.locator.candidates);
  check('locator keeps structural fallbacks', saved.locator.candidates.length >= 2 && saved.locator.candidates.some((s) => s.includes('nth-of-type')), saved.locator.candidates);
  check('history seeded with first price', saved.history.length === 1 && saved.history[0].v === 249);
  await waitFor(async () => ((await product.locator('#__watcher_pick_toast').textContent().catch(() => '')) || '').includes('Watching '), { label: 'success toast' });
  check('page shows a success toast', true);
  check('picker layer is removed after picking', (await product.locator('#__watcher_pick_layer').count()) === 0);
  check('badge shows the watch count', (await swEval(() => chrome.action.getBadgeText({}))) === '1');
  const alarm = await swEval(() => chrome.alarms.get('watcher-tick').then((a) => (a ? { period: a.periodInMinutes } : null)));
  check('alarm scheduled every 5 minutes', alarm && alarm.period === 5, alarm);
  await installNotifSpy();
  check('no notification before any change', (await getNotifCalls()).length === 0);

  /* --------------------------------------------------------------- 2. popup */
  console.log('\nPopup');
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.bringToFront();
  await popup.waitForSelector('.watch');
  const fmt = (v, c) => popup.evaluate(([a, b]) => WatcherPrice.formatPrice(a, b), [v, c]);
  check('popup lists the watch at its current price', (await popup.locator('.w-price').textContent()) === (await fmt(249, 'USD')));
  check('popup shows no change yet', (await popup.locator('.w-change').count()) === 0 && (await popup.locator('.w-sub').textContent()).includes('No change yet'));
  check('popup title is the page title', (await popup.locator('.w-title').textContent()).includes('Test Shirt'));
  check('popup empty state is hidden', await popup.locator('#empty').isHidden());
  check('popup has no check-interval control (checks are fixed at 5 minutes)', (await popup.locator('#interval').count()) === 0);

  // The popup-as-tab is not a product page: the button must refuse with a hint, not crash
  await popup.click('#pick');
  await waitFor(async () => ((await popup.locator('#toast').textContent().catch(() => '')) || '').includes('Open a normal product page'), { label: 'refusal toast' });
  check('pick button refuses non-web pages with a clear message', true);

  /* ---------------------------------------------------------- 3. price drop */
  console.log('\nPrice change: drop');
  state.amount = '199.00';
  await installNotifSpy();
  await popup.click('#checkAll');
  let w = await waitFor(async () => { const x = (await getWatches())[0]; return x && x.value === 199 && x.status === 'ok' ? x : null; }, { label: 'price drop applied' });
  check('drop detected: value 249 -> 199', w.lastChange && w.lastChange.from === 249 && w.lastChange.to === 199 && w.lastChange.dir === 'down', w.lastChange);
  check('drop percent computed', Math.abs(w.lastChange.pct - (-20.08)) < 0.02, w.lastChange.pct);
  check('history appended', w.history.length === 2 && w.history[1].v === 199);
  await popup.waitForSelector('.w-change.down');
  check('popup price updated to ' + (await fmt(199, 'USD')), (await popup.locator('.w-price').textContent()) === (await fmt(199, 'USD')));
  const downText = ((await popup.locator('.w-change.down').textContent()) || '');
  check('popup shows a down change as plain colored text', downText.startsWith('↓ ') && downText.includes(await fmt(50, 'USD')) && downText.includes('(20.1%)'), downText);
  check('popup sub line names the old price', (await popup.locator('.w-sub').textContent()).includes('Dropped from ' + (await fmt(249, 'USD'))));
  const calls1 = await waitFor(async () => { const c = await getNotifCalls(); return c.length === 1 ? c : null; }, { label: 'drop notification' });
  check('notification title: dropped 249 -> 199', calls1[0].title === `Price dropped: ${await fmt(249, 'USD')} → ${await fmt(199, 'USD')}`, calls1[0].title);
  check('notification body carries title, pct and host', calls1[0].message.includes('Test Shirt') && calls1[0].message.includes('-20.1%') && calls1[0].contextMessage === `127.0.0.1:${server.address().port}`, calls1[0]);
  const live = await getAllNotifs();
  check('browser reports the notification as active', Object.keys(live).length === 1, Object.keys(live));

  /* ------------------------------------------------------- 4. unchanged check */
  console.log('\nPrice change: none');
  const checkedBefore = w.lastCheckedAt;
  const changedBefore = w.lastChange.at;
  await popup.click('#checkAll');
  w = await waitFor(async () => { const x = (await getWatches())[0]; return x && x.lastCheckedAt > checkedBefore && x.status === 'ok' ? x : null; }, { label: 'second check completed' });
  await waitFor(async () => (await popup.locator('#checkAll').textContent()) === 'Check all', { label: 'check-all button reset' });
  check('same price is not a change', w.value === 199 && w.lastChange.at === changedBefore && w.history.length === 2, { value: w.value, lastChangeAt: w.lastChange.at === changedBefore });
  await sleep(600);
  check('no extra notification for the same price', (await getNotifCalls()).length === 1, (await getNotifCalls()).length);

  /* --------------------------------------------------------- 5. price rise */
  console.log('\nPrice change: rise');
  state.amount = '219.50';
  await installNotifSpy();
  await popup.locator('.watch .w-actions button').first().click();
  w = await waitFor(async () => { const x = (await getWatches())[0]; return x && x.value === 219.5 && x.lastChange && x.lastChange.at !== changedBefore ? x : null; }, { label: 'price rise applied' });
  check('rise detected: 199 -> 219.50', w.lastChange.from === 199 && w.lastChange.to === 219.5 && w.lastChange.dir === 'up' && w.lastChange.pct > 0, w.lastChange);
  await popup.waitForSelector('.w-change.up');
  const upText = ((await popup.locator('.w-change.up').textContent()) || '');
  check('popup swaps to an up change', (await popup.locator('.w-change.down').count()) === 0 && upText.startsWith('↑ ') && upText.includes(await fmt(20.5, 'USD')) && upText.includes('(10.3%)'), upText);
  const calls2 = await waitFor(async () => { const c = await getNotifCalls(); return c.length === 2 ? c : null; }, { label: 'rise notification' });
  check('notification title: increased 199 -> 219.50', calls2[1].title === `Price increased: ${await fmt(199, 'USD')} → ${await fmt(219.5, 'USD')}`, calls2[1].title);
  check('rise notification shows a positive percent', calls2[1].message.includes('+10.3%'), calls2[1].message);

  /* ----------------------------------------------------- 6. price missing */
  console.log('\nPrice missing');
  state.hidePrice = true;
  await installNotifSpy();
  const changeCountBefore = w.history.length;
  await popup.click('#checkAll');
  w = await waitFor(async () => { const x = (await getWatches())[0]; return x && x.status === 'missing' ? x : null; }, { label: 'missing state recorded', timeout: 30000 });
  check('last good price is kept when the element disappears', w.value === 219.5 && w.lastChange.dir === 'up', { value: w.value, status: w.status });
  check('miss counter starts at 1', w.misses === 1, w.misses);
  check('history untouched by failed read', w.history.length === changeCountBefore);
  await popup.waitForSelector('.dot.warn');
  check('popup warns the price was not found', ((await popup.locator('.status-text').textContent()) || '').includes('not found'), await popup.locator('.status-text').textContent());
  await sleep(500);
  check('no notification for a missing price', (await getNotifCalls()).length === 2, (await getNotifCalls()).length);

  /* ----------------------------------------------------------- 7. recovery */
  console.log('\nRecovery');
  state.hidePrice = false;
  state.amount = '180.00';
  await installNotifSpy();
  await popup.click('#checkAll');
  w = await waitFor(async () => { const x = (await getWatches())[0]; return x && x.status === 'ok' && x.value === 180 ? x : null; }, { label: 'recovered with new price' });
  check('recovery notices a new drop from the last good price: 219.50 -> 180', w.lastChange.from === 219.5 && w.lastChange.to === 180 && w.lastChange.dir === 'down', w.lastChange);
  check('misses reset after recovery', w.misses === 0);
  const calls3 = await waitFor(async () => { const c = await getNotifCalls(); return c.length === 3 ? c : null; }, { label: 'recovery notification' });
  check('notification title: dropped 219.50 -> 180', calls3[2].title === `Price dropped: ${await fmt(219.5, 'USD')} → ${await fmt(180, 'USD')}`, calls3[2].title);
  await popup.waitForSelector('.dot.ok');

  /* -------------------------------------------------------------- 8. remove */
  console.log('\nRemove');
  await popup.locator('.watch .w-actions button').nth(1).click();
  await waitFor(async () => (await getWatches()).length === 0, { label: 'watch removed' });
  await popup.waitForSelector('#empty', { state: 'visible' });
  check('removing the last watch shows the empty state', await popup.locator('.watch').count() === 0);
  check('badge clears when no watches remain', (await swEval(() => chrome.action.getBadgeText({}))) === '');
  check('check-all disabled with nothing to check', await popup.locator('#checkAll').isDisabled());
} catch (e) {
  failures.push('exception: ' + (e && e.message ? e.message : String(e)));
  console.error('\nE2E aborted:', e);
  try { await product.screenshot({ path: path.join(__dirname, 'failure-product.png') }); } catch {}
  try { for (const p of context.pages()) { if (p.url().includes('popup.html')) await p.screenshot({ path: path.join(__dirname, 'failure-popup.png') }); } } catch {}
} finally {
  await context.close().catch(() => {});
  server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log('Failed: ' + failures.join(' | ')); process.exit(1); }
