/* End-to-end proof for the optional ntfy phone push.
   Uses a local stub that imitates an ntfy server (accepts POST / with a JSON publish body),
   so nothing leaves the machine. Drives the popup UI and the real background checker:
   popup validation -> Send test (ok + 403 failure) -> price drop sends push -> notify off sends none
   -> cleared topic sends none. Usage: node ntfy-flow.mjs */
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
const HEADLESS = process.env.HEADLESS === '1';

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

/* ------------------------------------------------- fixture page + ntfy stub */
const state = { amount: '249.00' };
const pushRequests = [];

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && u.pathname === '/') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch (e) { /* keep null */ }
      pushRequests.push({ method: req.method, path: u.pathname, headers: req.headers, body, raw });
      if (body && body.topic === 'reject') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'test-push' }));
      }
    });
    return;
  }
  if (req.method === 'GET' && u.pathname === '/product') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Push Test Shirt — Demo Store</title></head>
<body style="font-family:system-ui;padding:48px;max-width:660px;margin:0 auto;color:#0f172a">
  <h1 style="margin:0 0 8px">Push Test Shirt</h1>
  <p style="color:#64748b;margin:0 0 24px">Soft cotton, regular fit.</p>
  <p id="product-price" data-testid="price" style="font-size:34px;font-weight:700">$<span id="amt">${state.amount}</span></p>
</body></html>`);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const productUrl = base + '/product';
const validNtfy = base + '/pricetest';
const rejectNtfy = base + '/reject';

/* ------------------------------------------------------------------ browser */
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-ntfy-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: findChrome(),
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

let extSW = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20000 }).catch(() => null);
if (!extSW) {
  console.error('No extension service worker appeared (branded Chrome ignores --load-extension).');
  await context.close(); server.close(); process.exit(2);
}
const extId = new URL(extSW.url()).host;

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
const getWatches = () => swEval(async () => (await chrome.storage.local.get('watches')).watches || []);
const getSettings = () => swEval(async () => (await chrome.storage.local.get('settings')).settings || {});

try {
  await swEval(() => {
    if (self.__notifSpyInstalled) return;
    self.__notifSpyInstalled = true;
    const orig = chrome.notifications.create.bind(chrome.notifications);
    chrome.notifications.create = function (id, opts, cb) {
      try {
        chrome.storage.session.get('__notifCalls').then((o) => {
          const calls = Array.isArray(o.__notifCalls) ? o.__notifCalls : [];
          calls.push({ id, title: opts && opts.title, message: opts && opts.message });
          return chrome.storage.session.set({ __notifCalls: calls });
        }).catch(() => {});
      } catch (e) { /* ignore */ }
      return cb ? orig(id, opts, cb) : orig(id, opts);
    };
  });
  const getNotifCalls = () => swEval(async () => (await chrome.storage.session.get('__notifCalls')).__notifCalls || []);

  /* ----------------------------------------------- save a watch on fixture */
  const product = await context.newPage();
  await product.goto(productUrl);
  await product.bringToFront();
  const tabId = await swEval(async (url) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === url);
    return t ? t.id : null;
  }, productUrl);
  if (tabId == null) throw new Error('product tab not found');
  await swEval(async (id) => {
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['price-core.js', 'picker.js'] });
  }, tabId);
  await product.waitForSelector('#__watcher_pick_layer', { state: 'attached', timeout: 5000 });
  const box = await product.locator('#product-price #amt').boundingBox();
  const px = box.x + box.width / 2;
  const py = box.y + box.height / 2;
  await product.mouse.move(px, py);
  await waitFor(async () => ((await product.locator('#__watcher_pick_tip').textContent().catch(() => '')) || '').includes('Watch'), { label: 'price tooltip' });
  await product.mouse.click(px, py);
  const saved = await waitFor(async () => { const w = await getWatches(); return w.length === 1 ? w[0] : null; }, { label: 'watch saved' });
  check('fixture watch saved at $249.00', saved.value === 249 && saved.currency === 'USD', { value: saved.value, currency: saved.currency });

  /* ------------------------------------------------------------ popup UI */
  console.log('\nPopup push settings');
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.bringToFront();
  await popup.waitForSelector('.watch');
  check('popup has the phone push section', (await popup.locator('#ntfy').count()) === 1 && (await popup.locator('#pushTitle').textContent()) === 'Phone push');
  check('field placeholder explains topic/URL input', (await popup.locator('#ntfy').getAttribute('placeholder')).includes('your-topic'));
  check('Send test button starts enabled', (await popup.locator('#ntfyTest').textContent()) === 'Send test' && !(await popup.locator('#ntfyTest').isDisabled()));
  check('push topic is empty by default', (await popup.locator('#ntfy').inputValue()) === '');

  // invalid topic is refused and not saved
  await popup.fill('#ntfy', 'bad topic!');
  await popup.locator('#ntfy').blur();
  await waitFor(async () => ((await popup.locator('#toast').textContent().catch(() => '')) || '').includes('Topic must be'), { label: 'invalid topic toast' });
  check('invalid topic shows a clear error', true);
  check('invalid topic is not saved', !(await getSettings()).ntfyUrl && pushRequests.length === 0, { settings: await getSettings(), requests: pushRequests.length });

  // server rejection is surfaced and the button recovers
  await popup.fill('#ntfy', rejectNtfy);
  await popup.locator('#ntfy').blur();
  await waitFor(async () => (await getSettings()).ntfyUrl === rejectNtfy, { label: 'reject URL saved' });
  await popup.click('#ntfyTest');
  await waitFor(async () => pushRequests.length === 1, { label: 'rejected test request' });
  await waitFor(async () => ((await popup.locator('#toast').textContent().catch(() => '')) || '').includes('Push failed'), { label: 'push failure toast' });
  const failToast = await popup.locator('#toast').textContent();
  check('ntfy HTTP error is shown in the popup', failToast.includes('HTTP 403') && failToast.includes('forbidden'), failToast);
  await waitFor(async () => (await popup.locator('#ntfyTest').textContent()) === 'Send test' && !(await popup.locator('#ntfyTest').isDisabled()), { label: 'Send test button re-enabled' });
  check('Send test re-enables after a failure', true);

  // valid topic + Send test
  await popup.fill('#ntfy', validNtfy);
  await popup.locator('#ntfy').blur();
  await waitFor(async () => (await getSettings()).ntfyUrl === validNtfy, { label: 'valid ntfy URL saved' });
  check('configured push URL is stored in settings', (await getSettings()).ntfyUrl === validNtfy);
  await popup.click('#ntfyTest');
  await waitFor(async () => pushRequests.length === 2, { label: 'test push request' });
  await waitFor(async () => ((await popup.locator('#toast').textContent().catch(() => '')) || '').includes('Test push sent'), { label: 'test push success toast' });
  const testReq = pushRequests[1];
  check('test push POSTs JSON to the ntfy server root', testReq.method === 'POST' && testReq.path === '/', { method: testReq.method, path: testReq.path });
  check('test push is JSON and asks ntfy not to cache it', testReq.headers['content-type'] === 'application/json' && testReq.headers['cache'] === 'no', { type: testReq.headers['content-type'], cache: testReq.headers['cache'] });
  check('test push body targets the configured topic', testReq.body && testReq.body.topic === 'pricetest', testReq.body);
  check('test push has test title/message/tag', testReq.body.title === 'Watcher — Price test' && testReq.body.message.includes('Phone push is working') && Array.isArray(testReq.body.tags) && testReq.body.tags[0] === 'white_check_mark', testReq.body);
  check('popup confirms the test push was sent', true);

  /* ----------------------------------------------- price drop -> push */
  console.log('\nPrice change with push enabled');
  state.amount = '199.00';
  await popup.click('#checkAll');
  const dropped = await waitFor(async () => {
    const w = (await getWatches())[0];
    return w && w.value === 199 && w.lastChange && w.lastChange.dir === 'down' ? w : null;
  }, { label: 'price drop applied' });
  check('drop detected 249 -> 199', dropped.lastChange.from === 249 && dropped.lastChange.to === 199, dropped.lastChange);
  await waitFor(async () => pushRequests.length === 3, { label: 'change push request' });
  const pushReq = pushRequests[2];
  const from = formatPrice(249, 'USD');
  const to = formatPrice(199, 'USD');
  check('change push goes to the configured topic', pushReq.body.topic === 'pricetest', pushReq.body);
  check('change push title names drop and prices', pushReq.body.title === `Price dropped: ${from} → ${to}`, pushReq.body.title);
  check('change push body has product title and percent', pushReq.body.message.includes('Push Test Shirt') && pushReq.body.message.includes('-20.1%'), pushReq.body.message);
  check('change push click opens the product page', pushReq.body.click === productUrl, pushReq.body.click);
  check('change push is high priority with a down tag', pushReq.body.priority === 4 && Array.isArray(pushReq.body.tags) && pushReq.body.tags[0] === 'arrow_down', pushReq.body);
  check('desktop notification still fires too', (await waitFor(async () => { const c = await getNotifCalls(); return c.length >= 1 ? c : null; }, { label: 'desktop notification' })).length >= 1);
  await sleep(400);
  check('exactly one push per change', pushRequests.length === 3, pushRequests.length);

  /* ------------------------------------------- notify off -> no push */
  console.log('\nNotify toggle off');
  await popup.uncheck('#notify');
  await waitFor(async () => (await getSettings()).notify === false, { label: 'notify off saved' });
  state.amount = '219.50';
  await popup.click('#checkAll');
  const rose = await waitFor(async () => {
    const w = (await getWatches())[0];
    return w && w.value === 219.5 && w.lastChange && w.lastChange.dir === 'up' ? w : null;
  }, { label: 'price rise applied' });
  check('rise still tracked while notifications are off', rose.lastChange.from === 199 && rose.lastChange.to === 219.5, rose.lastChange);
  await sleep(700);
  check('no push is sent when Notify on change is off', pushRequests.length === 3, pushRequests.length);

  /* --------------------------------------------- cleared topic -> no push */
  console.log('\nNotify back on, topic cleared');
  await popup.check('#notify');
  await waitFor(async () => (await getSettings()).notify === true, { label: 'notify on saved' });
  await popup.fill('#ntfy', '');
  await popup.locator('#ntfy').blur();
  await waitFor(async () => (await getSettings()).ntfyUrl === '', { label: 'topic cleared' });
  check('clearing the field disables push', (await getSettings()).ntfyUrl === '');
  state.amount = '180.00';
  await popup.click('#checkAll');
  const droppedAgain = await waitFor(async () => {
    const w = (await getWatches())[0];
    return w && w.value === 180 && w.lastChange && w.lastChange.from === 219.5 ? w : null;
  }, { label: 'second drop applied' });
  check('drop 219.50 -> 180 tracked without push', droppedAgain.lastChange.to === 180, droppedAgain.lastChange);
  await sleep(700);
  check('no push after clearing the topic', pushRequests.length === 3, pushRequests.length);
} catch (e) {
  failures.push('exception: ' + ((e && e.message) || e));
  console.error('ntfy flow aborted:', (e && e.stack) || e);
} finally {
  await context.close().catch(() => {});
  server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) { console.log('Failed: ' + failures.join(' | ')); process.exit(1); }
process.exit(0);
