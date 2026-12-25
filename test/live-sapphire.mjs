/* Live demo on Sapphire (sapphireonline.pk), driven in a real visible Chrome window.
   Playwright launches the browser with the unpacked extension and a persistent profile
   (.demo-profile). The REAL toolbar popup is opened with chrome.action.openPopup() and driven
   over raw CDP (Playwright does not expose action popups as pages).

   Flow: Sapphire product page -> real popup -> click "Watch price on this page" -> picker ->
   hover + click the real "Rs.3,990" price -> watch saved (PKR) -> popup shows it -> Check ->
   background checker loads Sapphire again -> no false change -> popup says "Checked just now".

   At the end the window is LEFT OPEN with the watch stored and the 5-minute alarm armed.
   The script stays alive holding the browser until you close the window (or kill the process).
   Usage: node live-sapphire.mjs            (screenshots -> ../screenshots/, result -> ../screenshots/live-result.json) */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import '../price-core.js';
import { connectBrowserWs, attach, sleep, waitFor } from './lib/cdp.mjs';

const { formatPrice } = globalThis.WatcherPrice;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(__dirname, '..');
const PROFILE = path.resolve(EXT, '.demo-profile');
const SHOTS = path.resolve(EXT, 'screenshots');
const PRODUCT_URL = process.env.PRODUCT_URL || 'https://sapphireonline.pk/collections/ready-to-wear/products/2PCSTFGQ439S_999.html';
const RESULT_FILE = path.join(SHOTS, 'live-result.json');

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

fs.mkdirSync(SHOTS, { recursive: true });
for (const f of fs.readdirSync(SHOTS)) if (f.endsWith('.png')) fs.rmSync(path.join(SHOTS, f), { force: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const result = { startedAt: new Date().toISOString(), checks: [], passed: 0, failed: 0, screenshots: [], error: null, watch: null, leftOpen: false };
function saveResult() { try { fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2)); } catch (e) { /* ignore */ } }
function check(name, cond, detail) {
  if (cond) { result.passed++; console.log(`  PASS  ${name}`); }
  else { result.failed++; console.log(`  FAIL  ${name}${detail !== undefined ? '  ->  ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); }
  result.checks.push({ name, ok: !!cond, detail: cond ? undefined : detail });
  saveResult();
}

const context = await chromium.launchPersistentContext(PROFILE, {
  executablePath: findChrome(),
  headless: false,
  viewport: { width: 1280, height: 630 },
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--disable-features=Translate,msEdgeTranslate'
  ]
});

let sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20000 }).catch(() => null);
if (!sw) { console.error('No extension service worker appeared'); await context.close(); process.exit(2); }
const EXT_ID = new URL(sw.url()).host;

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

let cdp = null;
let product = null;
let popupTargetId = null;
let popup = null;

async function popupShot(name) {
  const r = await popup.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
  result.screenshots.push(name);
  console.log('  saved screenshots/' + name);
}
async function pageShot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, name) });
  result.screenshots.push(name);
  console.log('  saved screenshots/' + name);
}
async function clickInPopup(x, y) {
  await popup.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await sleep(60);
  await popup.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(40);
  await popup.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
const popupRect = (selector) => `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: (el.innerText || '').trim(), disabled: !!el.disabled }; })()`;

async function openRealPopup() {
  await product.bringToFront();
  await sleep(350);
  const r = await swEval(() => chrome.action.openPopup().then(() => 'ok').catch((e) => 'ERR ' + ((e && e.message) || e)));
  if (r !== 'ok') throw new Error('chrome.action.openPopup failed: ' + r);
  const t = await waitFor(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    return targetInfos.find((x) => x.url.includes(`chrome-extension://${EXT_ID}/popup.html`));
  }, { label: 'toolbar popup target', timeout: 8000 });
  popupTargetId = t.targetId;
  popup = await attach(cdp, t.targetId);
  await popup.send('Page.enable');
  await waitFor(async () => { try { return await popup.evaluate("document.readyState === 'complete' && !!document.getElementById('pick')"); } catch (e) { return false; } }, { label: 'popup DOM', timeout: 8000 });
  await sleep(550); // popup init(): storage read, render, active-tab lookup
}
async function closePopup() {
  if (!popupTargetId) return;
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    if (targetInfos.some((t) => t.targetId === popupTargetId)) await cdp.send('Target.closeTarget', { targetId: popupTargetId });
  } catch (e) { /* already closed */ }
  popupTargetId = null;
  popup = null;
}

try {
  /* ------------------------------------------------ raw CDP for the popup */
  let wsUrl = null;
  for (let i = 0; i < 60 && !wsUrl; i++) {
    const f = path.join(PROFILE, 'DevToolsActivePort');
    if (fs.existsSync(f)) {
      const [port, wsPath] = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/);
      if (port && wsPath) wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
    }
    if (!wsUrl) await sleep(100);
  }
  if (!wsUrl) throw new Error('DevToolsActivePort not found in the demo profile');
  cdp = await connectBrowserWs(wsUrl);
  console.log(`Browser: Chrome for Testing · extension ${EXT_ID}`);

  /* ---------------------------------------------------- 1. the product page */
  console.log('\n1. Sapphire product page');
  product = await context.newPage();
  await product.goto(PRODUCT_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await product.waitForSelector('#maincontent .prices .price .value.cc-price', { timeout: 60000 });
  await product.bringToFront();
  await sleep(1500); // let images and the size/price block settle
  const pageUrl = product.url();
  const pageTitle = await product.title();
  console.log(`  page: ${pageTitle}\n        ${pageUrl}`);
  check('Sapphire product page is open for real', pageUrl.includes('sapphireonline.pk'));
  check('it is the Solid Bedford Shirt page with price, colour and size block', (await product.locator('body').innerText()).includes('ADD TO BAG') && pageTitle.includes('2PCSTFGQ439S'));

  const price = await product.evaluate(() => {
    const els = Array.from(document.querySelectorAll('#maincontent .prices .price span.value.cc-price'));
    const el = els.find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: el.innerText.replace(/\s+/g, ' ').trim(), x: r.left + r.width / 2, y: r.top + r.height / 2, top: Math.round(r.top), left: Math.round(r.left) };
  });
  console.log('  main price element:', JSON.stringify(price));
  check('main price is visible in the viewport', !!price && /^Rs\.?\s?3,990$/.test(price.text), price);
  if (!price) throw new Error('price element not found in viewport');
  await pageShot(product, '00-sapphire-product.png');

  /* ------------------------------------ 2. real popup -> "Watch price" click */
  console.log('\n2. Real toolbar popup');
  await openRealPopup();
  await popupShot('01-popup-before.png');
  check('popup opens empty before any watch', (await popup.evaluate("document.getElementById('empty').hidden")) === false);
  const pickBtn = await popup.evaluate(popupRect('#pick'));
  check('popup shows the "Watch price on this page" button', !!pickBtn && pickBtn.text.replace(/\s+/g, ' ').includes('Watch price on this page'), pickBtn);
  await clickInPopup(pickBtn.x, pickBtn.y);

  await product.bringToFront();
  await product.waitForSelector('#__watcher_pick_layer', { timeout: 8000 });
  check('clicking the popup button injected the picker into the Sapphire tab', true);
  await waitFor(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    return !targetInfos.some((t) => t.targetId === popupTargetId);
  }, { label: 'popup to close itself', timeout: 5000 }).catch(() => null);
  popup = null; popupTargetId = null;

  /* ----------------------------------------------------- 3. pick the price */
  console.log('\n3. Picker on the live page');
  await sleep(300);
  await product.mouse.move(price.x, price.y);
  await sleep(120);
  await product.mouse.move(price.x + 1, price.y);
  const tip = await waitFor(async () => {
    const t = await product.locator('#__watcher_pick_tip').textContent().catch(() => '');
    return t && t.startsWith('Watch ') ? t : null;
  }, { label: 'picker tooltip', timeout: 6000 });
  const expectedFmt = formatPrice(3990, 'PKR');
  console.log('  tooltip:', JSON.stringify(tip), '· expected:', JSON.stringify('Watch ' + expectedFmt));
  check('tooltip reads the real price as PKR ("Rs.3,990" is not mistaken for INR)', tip === 'Watch ' + expectedFmt, `${tip} vs Watch ${expectedFmt}`);
  await pageShot(product, '02-picker-hover.png');

  await product.mouse.click(price.x, price.y);
  const toast = await waitFor(async () => {
    const t = await product.locator('#__watcher_pick_toast').textContent().catch(() => '');
    return t || null;
  }, { label: 'picker toast', timeout: 6000 });
  console.log('  toast:', JSON.stringify(toast));
  check('page confirms the price is being watched', toast.startsWith('Watching ') && toast.includes(expectedFmt), toast);
  await waitFor(async () => (await product.locator('#__watcher_pick_layer').count()) === 0, { label: 'picker layer removed', timeout: 5000 });
  await sleep(250);
  await pageShot(product, '03-watching-toast.png');

  const watches = await waitFor(async () => { const w = await getWatches(); return w.length === 1 ? w : null; }, { label: 'watch stored in chrome.storage.local', timeout: 6000 });
  const w0 = watches[0];
  result.watch = { title: w0.title, url: w0.url, value: w0.value, currency: w0.currency, candidates: w0.locator.candidates };
  saveResult();
  console.log('  stored watch:', JSON.stringify(result.watch, null, 1));
  check('watch stored: PKR 3,990.00 from the real Sapphire page', w0.value === 3990 && w0.currency === 'PKR', { value: w0.value, currency: w0.currency });
  check('watch carries the real product title and URL', w0.title === 'Straight Shirt 2PCSTFGQ439S Sapphire PK' && w0.url === pageUrl, { title: w0.title, url: w0.url });
  check('locator = structural path + path anchored to the nearest ancestor id', w0.locator.candidates.length === 2 && w0.locator.candidates[1].startsWith('#maincontent > '), w0.locator.candidates);
  check('first price stored as history, no change recorded yet', w0.history.length === 1 && w0.lastChange === null && w0.status === 'ok');
  check('extension badge shows 1 watch', (await swEval(() => chrome.action.getBadgeText({}))) === '1');
  const alarm = await swEval(() => chrome.alarms.get('watcher-tick').then((a) => (a ? { period: a.periodInMinutes } : null)));
  check('background alarm armed (every 5 minutes)', alarm && alarm.period === 5, alarm);

  /* --------------------------------------------- 4. popup lists the watch */
  console.log('\n4. Real popup now lists the watch');
  await openRealPopup();
  await waitFor(async () => { try { return await popup.evaluate("!!document.querySelector('.watch')"); } catch (e) { return false; } }, { label: 'watch card in popup', timeout: 8000 });
  const ps = JSON.parse(await popup.evaluate("JSON.stringify({ price: (document.querySelector('.w-price') || {}).textContent, title: (document.querySelector('.w-title') || {}).textContent, host: (document.querySelector('.w-host') || {}).textContent, sub: (document.querySelector('.w-sub') || {}).textContent, status: (document.querySelector('.status-text') || {}).textContent, emptyHidden: document.getElementById('empty').hidden, interval: document.getElementById('interval').value, badges: document.querySelectorAll('.w-badge').length })"));
  console.log('  popup:', JSON.stringify(ps));
  check('popup shows the live price', ps.price === expectedFmt, ps.price);
  check('popup shows the product title and host', ps.title.includes('Straight Shirt 2PCSTFGQ439S Sapphire PK') && ps.host === new URL(pageUrl).host, { title: ps.title, host: ps.host });
  check('popup says "No change yet" and hides the empty state', ps.sub.includes('No change yet') && ps.badges === 0 && ps.emptyHidden === true, ps);
  await sleep(450);
  await popupShot('04-popup-watching.png');

  /* ------------------------------------------- 5. background check, live */
  console.log('\n5. Check now — the checker tab loads Sapphire itself');
  const checkedBefore = w0.lastCheckedAt;
  const checkBtn = await popup.evaluate(popupRect('.watch .w-actions button'));
  check('popup has an enabled Check button', !!checkBtn && !checkBtn.disabled && checkBtn.text === 'Check', checkBtn);
  await clickInPopup(checkBtn.x, checkBtn.y);
  const after = await waitFor(async () => {
    const w = (await getWatches())[0];
    return w && w.lastCheckedAt > checkedBefore ? w : null;
  }, { label: 'background check to finish', timeout: 90000, interval: 400 });
  console.log('  checked:', JSON.stringify({ status: after.status, value: after.value, currency: after.currency, lastChange: after.lastChange, history: after.history.length, lastError: after.lastError }));
  check('background checker loaded Sapphire and read PKR 3,990.00 again', after.status === 'ok' && after.value === 3990 && after.currency === 'PKR', { status: after.status, value: after.value, lastError: after.lastError });
  check('no false alert: the same price is not a change', after.lastChange === null && after.history.length === 1, { lastChange: after.lastChange, history: after.history.length });

  let popupAfter = null;
  try {
    popupAfter = await waitFor(async () => {
      const s = JSON.parse(await popup.evaluate("JSON.stringify({ status: (document.querySelector('.status-text') || {}).textContent || '', sub: (document.querySelector('.w-sub') || {}).textContent || '', badge: document.querySelectorAll('.w-badge').length, checking: !!document.querySelector('.w-actions button').disabled })"));
      return s.status.startsWith('Checked ') && !s.checking ? s : null;
    }, { label: 'popup status to update', timeout: 8000 });
  } catch (e) { console.log('  (popup was not readable after the check: ' + e.message + ')'); }
  if (popupAfter) {
    console.log('  popup after check:', JSON.stringify(popupAfter));
    check('popup updates itself to "Checked just now"', popupAfter.status === 'Checked just now', popupAfter.status);
    check('popup still shows no price change', popupAfter.badge === 0 && popupAfter.sub.includes('No change yet'));
    await sleep(300);
    await popupShot('05-popup-checked.png');
  } else {
    result.checks.push({ name: 'popup status after check', ok: false, detail: 'popup not readable' });
    result.failed++;
  }

  /* ------------------------------------------------ 6. clean, leave it live */
  await closePopup();
  // Close the checker tab our check opened (it is not the product tab) so the window stays tidy.
  for (const p of context.pages()) {
    if (p !== product && p.url().includes('sapphireonline.pk')) await p.close().catch(() => {});
  }
  await product.bringToFront();
  await sleep(300);
  const finalWatches = await getWatches();
  check('watch persists in the profile after cleanup', finalWatches.length === 1 && finalWatches[0].value === 3990 && finalWatches[0].currency === 'PKR');
  check('product tab is the only page left', context.pages().filter((p) => p.url().startsWith('http')).every((p) => p === product), context.pages().map((p) => p.url()));

  result.endedAt = new Date().toISOString();
  result.leftOpen = true;
  saveResult();
  console.log(`\n${result.passed} passed, ${result.failed} failed`);
  console.log('LEAVING THE WINDOW OPEN — Sapphire page + watch + 5-minute alarm. Close the browser window (or kill this process) to end the demo.');
  // Hold the browser alive until the window is closed.
  await new Promise((resolve) => {
    context.on('close', resolve);
    setTimeout(resolve, 30 * 60 * 1000); // safety: release after 30 minutes even if the window is left open
  });
  cdp.close();
  process.exit(result.failed ? 1 : 0);
} catch (e) {
  result.error = (e && e.stack) || String(e);
  result.endedAt = new Date().toISOString();
  saveResult();
  console.error('Live demo aborted:', (e && e.stack) || e);
  try { if (product) await product.screenshot({ path: path.join(SHOTS, 'failure.png') }); } catch (e2) { /* ignore */ }
  try { await closePopup(); } catch (e2) { /* ignore */ }
  if (cdp) cdp.close();
  await context.close().catch(() => {});
  process.exit(1);
}
