/* Drives the REAL toolbar popup end to end. Playwright does not expose action popups as pages,
   so the popup is driven over raw CDP (DevToolsActivePort + Target.attachToTarget + Input.dispatchMouseEvent):
   open product tab -> chrome.action.openPopup() -> real click on "Watch price on this page" ->
   picker injected into the product tab -> pick the price (split currency/number spans) -> watch saved.
   Verifies activeTab + executeScript + picker injection + window.close() from the popup. */
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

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

const state = { amount: '249.00' };
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><title>Popup Flow Shirt</title><body style="font-family:system-ui;padding:48px">
    <h1>Popup Flow Shirt</h1>
    <div style="font-size:32px;font-weight:700">$<span id="amt">${state.amount}</span></div>
    <p>Some description text.</p></body>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/p`;
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-popup-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: findChrome(),
  headless: false,
  viewport: { width: 1000, height: 760 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0']
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const check = (name, cond, detail) => {
  if (cond) console.log(`  PASS  ${name}`);
  else { failures.push(name); console.log(`  FAIL  ${name}${detail !== undefined ? '  ->  ' + JSON.stringify(detail) : ''}`); }
};
const hardStop = setTimeout(() => { console.error('popup-flow hard timeout after 100s'); process.exit(3); }, 100000);

function cdpConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
      }
    });
    ws.addEventListener('open', () => resolve({
      send: (method, params = {}, sessionId) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
      close: () => ws.close()
    }));
    ws.addEventListener('error', () => reject(new Error('CDP websocket failed')));
  });
}

let sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => null);
if (!sw) { console.error('no service worker'); await context.close(); server.close(); process.exit(2); }
const extId = new URL(sw.url()).host;
let cdp = null;

try {
  const product = await context.newPage();
  await product.goto(url);
  await product.bringToFront();
  await sleep(300);

  // Raw CDP connection to the browser endpoint (for the action popup target only).
  let wsUrl = null;
  for (let i = 0; i < 50 && !wsUrl; i++) {
    const f = path.join(userDataDir, 'DevToolsActivePort');
    if (fs.existsSync(f)) {
      const [port, wsPath] = fs.readFileSync(f, 'utf8').trim().split(/\r?\n/);
      if (port && wsPath) wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
    }
    if (!wsUrl) await sleep(100);
  }
  if (!wsUrl) throw new Error('browser CDP endpoint not found in DevToolsActivePort');
  cdp = await cdpConnect(wsUrl);

  const opened = await sw.evaluate(async () => {
    try { await chrome.action.openPopup(); return 'ok'; } catch (e) { return String((e && e.message) || e); }
  });
  await sleep(500);

  // Find the real popup target.
  let popupTarget = null;
  for (let i = 0; i < 30 && !popupTarget; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    popupTarget = targetInfos.find((t) => t.url.includes(`chrome-extension://${extId}/popup.html`)) || null;
    if (!popupTarget) await sleep(150);
  }
  check('real action popup opened', !!popupTarget, opened);
  if (!popupTarget) throw new Error('popup target not found; openPopup said: ' + opened + '; targets: ' + JSON.stringify((await cdp.send('Target.getTargets')).targetInfos.map((t) => [t.type, t.url.slice(0, 60)])));

  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popupTarget.targetId, flatten: true });
  const evalInPopup = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error('popup eval failed: ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    return r.result.value;
  };

  const btn = await evalInPopup(`(() => { const b = document.getElementById('pick'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.innerText.trim() }; })()`);
  check('popup rendered the pick button', !!btn && btn.text.includes('Watch price on this page'), btn);
  // Let layout settle, then trust-click it.
  await sleep(250);
  const btn2 = await evalInPopup(`(() => { const r = document.getElementById('pick').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: btn2.x, y: btn2.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: btn2.x, y: btn2.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: btn2.x, y: btn2.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);

  await product.bringToFront();
  const layer = await product.waitForSelector('#__watcher_pick_layer', { timeout: 6000 }).catch(() => null);
  if (!layer) {
    const popupText = await evalInPopup(`document.getElementById('toast') ? document.getElementById('toast').textContent : '(no toast)'`).catch((e) => 'eval failed: ' + e.message);
    check('clicking the popup button injects the picker into the product tab', false, popupText);
    throw new Error('picker not injected from popup button; popup toast: ' + popupText);
  }
  check('clicking the popup button injects the picker into the product tab', true);

  // Popup should close itself.
  let popupGone = false;
  for (let i = 0; i < 30 && !popupGone; i++) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    popupGone = !targetInfos.some((t) => t.targetId === popupTarget.targetId);
    if (!popupGone) await sleep(100);
  }
  check('popup closes itself after injecting the picker', popupGone);

  // Pick the price: "$" and "249.00" are separate nodes; the picker should climb to the wrapper.
  await sleep(250);
  const amt = await product.locator('#amt').boundingBox();
  await product.mouse.move(amt.x + amt.width / 2, amt.y + amt.height / 2);
  await product.waitForFunction(() => (document.getElementById('__watcher_pick_tip') || {}).textContent?.startsWith('Watch '), null, { timeout: 4000 });
  const tip = await product.locator('#__watcher_pick_tip').textContent();
  check('tooltip reads the full price across adjacent spans', tip === 'Watch $249.00', tip);
  await product.mouse.click(amt.x + amt.width / 2, amt.y + amt.height / 2);

  let watches = [];
  for (let i = 0; i < 80; i++) {
    watches = await sw.evaluate(async () => (await chrome.storage.local.get('watches')).watches || []);
    if (watches.length) break;
    await sleep(150);
  }
  check('popup -> picker -> save produced one watch at $249 USD', watches.length === 1 && watches[0].value === 249 && watches[0].currency === 'USD', watches.map((w) => ({ v: w.value, c: w.currency })));
  check('saved locator has structural fallback for the wrapper element', !!watches[0] && watches[0].locator.candidates.some((s) => s.includes('nth-of-type')), watches[0] && watches[0].locator.candidates);
  await product.waitForFunction(() => (document.getElementById('__watcher_pick_toast') || {}).textContent?.includes('Watching '), null, { timeout: 4000 });
  check('success toast appears on the page', true);
} catch (e) {
  failures.push('exception: ' + ((e && e.message) || e));
  console.error('Popup flow aborted:', (e && e.message) || e);
} finally {
  try { cdp && cdp.close(); } catch {}
  await context.close().catch(() => {});
  server.close();
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
clearTimeout(hardStop);
console.log(failures.length ? `\n${failures.length} failed: ${failures.join(' | ')}` : '\nAll popup-flow checks passed');
process.exit(failures.length ? 1 : 0);
