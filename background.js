/* Watcher — Price · MV3 service worker.
   Owns storage, the alarm tick, the hidden checker tab, extraction and notifications. */
importScripts('price-core.js', 'ntfy-core.js');
const { formatPrice } = self.WatcherPrice;
const Ntfy = self.WatcherNtfy;

const STORE_KEY = 'watches';
const SETTINGS_KEY = 'settings';
const CHECK_TAB_KEY = 'checkerTabId';
const TICK = 'watcher-tick';
const DEFAULT_SETTINGS = { intervalMin: 5, notify: true, ntfyUrl: '' };
const MAX_HISTORY = 100;
const LOAD_TIMEOUT_MS = 30000;
const SETTLE_MS = 400;
const EXTRACT_ATTEMPTS = 5;
const EXTRACT_RETRY_MS = 800;
const EPSILON = 0.005;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/* ------------------------------------------------------------------ storage */

async function getWatches() {
  const o = await chrome.storage.local.get(STORE_KEY);
  return Array.isArray(o[STORE_KEY]) ? o[STORE_KEY] : [];
}

async function setWatches(watches) {
  await chrome.storage.local.set({ [STORE_KEY]: watches });
  updateBadge(watches);
}

async function getSettings() {
  const o = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(o[SETTINGS_KEY] || {}) };
}

function updateBadge(watches) {
  const n = (watches || []).length;
  chrome.action.setBadgeText({ text: n ? String(n) : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: '#2563eb' }).catch(() => {});
  if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ color: '#ffffff' }).catch(() => {});
}

/* ------------------------------------------------------------------- alarm */

async function ensureAlarm() {
  const { intervalMin } = await getSettings();
  const period = Math.max(1, Number(intervalMin) || DEFAULT_SETTINGS.intervalMin);
  const existing = await chrome.alarms.get(TICK);
  if (!existing || existing.periodInMinutes !== period) {
    await chrome.alarms.create(TICK, { delayInMinutes: period, periodInMinutes: period });
  }
}

/* ----------------------------------------------------------- watch creation */

function cleanTitle(title, host) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  return (t || host).slice(0, 90);
}

async function saveWatch(payload) {
  const p = payload || {};
  let u;
  try { u = new URL(p.url); } catch (e) { throw new Error('Invalid page URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http/https pages can be watched');
  u.hash = '';
  const locator = {
    candidates: Array.isArray(p.locator && p.locator.candidates)
      ? p.locator.candidates.filter((s) => typeof s === 'string' && s.length > 0 && s.length < 500).slice(0, 12)
      : [],
    sample: p.locator && p.locator.sample ? p.locator.sample : null
  };
  if (!locator.candidates.length) throw new Error('No usable locator for that element');
  const value = Number(p.price && p.price.value);
  if (!Number.isFinite(value) || value < 0) throw new Error('No price value to watch');
  const currency = typeof (p.price && p.price.currency) === 'string' ? p.price.currency : null;

  const now = Date.now();
  const watch = {
    id: crypto.randomUUID(),
    url: u.href,
    origin: u.origin,
    host: u.host,
    title: cleanTitle(p.title, u.host),
    locator,
    currency,
    value: round2(value),
    firstValue: round2(value),
    firstSeenAt: now,
    createdAt: now,
    lastCheckedAt: now,
    lastOkAt: now,
    lastChange: null,
    status: 'ok',
    misses: 0,
    lastError: '',
    history: [{ t: now, v: round2(value) }]
  };

  const watches = await getWatches();
  // Clicking the same element again refreshes that watch instead of duplicating it.
  const sig = (w) => w.url + '|' + ((w.locator && w.locator.candidates && w.locator.candidates[0]) || '');
  const idx = watches.findIndex((w) => sig(w) === sig(watch));
  if (idx !== -1) {
    watch.id = watches[idx].id;
    watches[idx] = watch;
  } else {
    watches.unshift(watch);
  }
  await setWatches(watches);
  await ensureAlarm();
  return watch.id;
}

/* -------------------------------------------------------------- checker tab */

async function getCheckerTab() {
  try {
    const stored = await chrome.storage.session.get(CHECK_TAB_KEY);
    const id = stored[CHECK_TAB_KEY];
    if (id != null) {
      try { const t = await chrome.tabs.get(id); if (t) return t; } catch (e) { /* gone */ }
    }
  } catch (e) { /* session storage unavailable */ }
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  try { await chrome.storage.session.set({ [CHECK_TAB_KEY]: tab.id }); } catch (e) { /* ignore */ }
  return tab;
}

function navigateAndWait(tabId, url) {
  return new Promise((resolve) => {
    let finished = false;
    let sawLoading = false;
    const finish = (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(err);
    };
    const onUpdated = (id, info) => {
      if (id !== tabId) return;
      if (info.status === 'loading') sawLoading = true;
      else if (info.status === 'complete' && sawLoading) finish(null);
    };
    const timer = setTimeout(() => finish(new Error('Page load timed out')), LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    (async () => {
      try {
        let current = null;
        try { current = await chrome.tabs.get(tabId); } catch (e) { /* closed */ }
        if (current && current.url === url) await chrome.tabs.reload(tabId);
        else await chrome.tabs.update(tabId, { url });
        // Safety net: if no loading event ever arrives (e.g. same-document navigation), resolve once complete.
        setTimeout(async () => {
          if (finished || sawLoading) return;
          try {
            const t = await chrome.tabs.get(tabId);
            if (t && t.status === 'complete') finish(null);
          } catch (e) { /* ignore */ }
        }, 700);
      } catch (e) {
        finish(e instanceof Error ? e : new Error(String(e)));
      }
    })();
  });
}

/* -------------------------------------------------- in-page extraction func */

/* Runs inside the visited tab via chrome.scripting.executeScript({ func }).
   Must be fully self-contained: it only may reference globalThis.WatcherPrice
   (injected just before as price-core.js in the same isolated world). */
function extractInPage(locator) {
  const WP = globalThis.WatcherPrice;
  const norm = (s) => WP.normalizeText(s);
  const PARSE_OPTS = { rsCurrency: WP.rsCurrencyForHost(location.hostname) };
  const textOf = (el) => {
    let t = '';
    try { t = el.innerText; } catch (e) { /* ignore */ }
    if (!t) t = el.textContent || '';
    return norm(t);
  };
  const out = { ok: false, reason: 'missing', detail: '' };
  const cands = locator && Array.isArray(locator.candidates) ? locator.candidates : [];
  let el = null;
  let matchedBy = -1;

  for (let i = 0; i < cands.length; i++) {
    const sel = cands[i];
    if (typeof sel !== 'string' || !sel) continue;
    let nodes;
    try { nodes = document.querySelectorAll(sel); } catch (e) { continue; }
    if (!nodes || nodes.length === 0) continue;
    if (nodes.length === 1) { el = nodes[0]; matchedBy = i; break; }
    // Ambiguous selector: keep the shortest visible node whose text parses as a price.
    let best = null;
    let bestLen = Infinity;
    for (let j = 0; j < nodes.length; j++) {
      const t = textOf(nodes[j]);
      if (!t || t.length > 120) continue;
      if (!WP.parsePrice(t, PARSE_OPTS)) continue;
      if (t.length < bestLen) { bestLen = t.length; best = nodes[j]; }
    }
    if (best) { el = best; matchedBy = i; break; }
  }

  if (!el) { out.detail = 'Price element not found on page'; return out; }
  const text = textOf(el);
  const parsed = WP.parsePrice(text, PARSE_OPTS);
  if (!parsed) { out.reason = 'no-price'; out.detail = 'No price in: ' + text.slice(0, 80); return out; }
  return { ok: true, value: parsed.value, currency: parsed.currency, text: text.slice(0, 120), matchedBy };
}

async function extractFromTab(tabId, locator) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['price-core.js'] });
    const [entry] = await chrome.scripting.executeScript({ target: { tabId }, func: extractInPage, args: [locator] });
    const r = entry && entry.result;
    if (!r || typeof r !== 'object') return { ok: false, reason: 'error', detail: 'Empty result from page' };
    return r;
  } catch (e) {
    return { ok: false, reason: 'error', detail: String((e && e.message) || e) };
  }
}

/* ---------------------------------------------------------------- checking */

async function checkOne(watchId) {
  const watches = await getWatches();
  const watch = watches.find((w) => w.id === watchId);
  if (!watch) return;
  const now = Date.now();
  let result = { ok: false, reason: 'error', detail: '' };

  try {
    const tab = await getCheckerTab();
    const loadErr = await navigateAndWait(tab.id, watch.url);
    let last = null;
    for (let attempt = 0; attempt < EXTRACT_ATTEMPTS; attempt++) {
      await sleep(attempt === 0 ? (loadErr ? 300 : SETTLE_MS) : EXTRACT_RETRY_MS);
      last = await extractFromTab(tab.id, watch.locator);
      if (last.ok || last.reason === 'error') break;
    }
    if (last && last.ok) {
      result = last;
    } else if (last) {
      result = {
        ok: false,
        reason: loadErr && last.reason === 'missing' ? 'load-timeout' : last.reason,
        detail: last.detail || (loadErr ? String(loadErr.message || loadErr) : '')
      };
    }
  } catch (e) {
    result = { ok: false, reason: 'error', detail: String((e && e.message) || e) };
  }

  await applyResult(watchId, result, now);
}

async function applyResult(watchId, r, now) {
  // Re-read right before writing so a watch removed during the check stays removed.
  const watches = await getWatches();
  const idx = watches.findIndex((w) => w.id === watchId);
  if (idx === -1) return;
  const w = { ...watches[idx] };
  w.lastCheckedAt = now;

  if (r.ok) {
    const next = round2(r.value);
    const prev = round2(w.value);
    w.status = 'ok';
    w.misses = 0;
    w.lastError = '';
    w.lastOkAt = now;
    if (typeof r.text === 'string') w.text = r.text.slice(0, 120);
    if (r.currency) w.currency = r.currency;

    if (Math.abs(next - prev) >= EPSILON) {
      const change = {
        from: prev,
        to: next,
        dir: next > prev ? 'up' : 'down',
        pct: prev > 0 ? ((next - prev) / prev) * 100 : null,
        at: now
      };
      w.value = next;
      w.lastChange = change;
      w.history = (Array.isArray(w.history) ? w.history : []).concat({ t: now, v: next }).slice(-MAX_HISTORY);
      watches[idx] = w;
      await setWatches(watches);
      await notifyChange(w, change);
      return;
    }
    w.value = next;
  } else {
    // Never overwrite the last good price with a failed read.
    w.status = r.reason || 'missing';
    w.misses = (w.misses || 0) + 1;
    w.lastError = String(r.detail || r.reason || '').slice(0, 200);
  }

  watches[idx] = w;
  await setWatches(watches);
}

async function notifyChange(w, c) {
  const settings = await getSettings();
  if (settings.notify === false) return;
  const from = formatPrice(c.from, w.currency);
  const to = formatPrice(c.to, w.currency);
  const pct = c.pct == null ? '' : `${c.pct > 0 ? '+' : ''}${c.pct.toFixed(1)}%`;
  const title = `${c.dir === 'down' ? 'Price dropped' : 'Price increased'}: ${from} → ${to}`;
  const message = w.title + (pct ? `  (${pct})` : '');
  try {
    await chrome.notifications.create(`watch:${w.id}:${c.at}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title,
      message,
      contextMessage: w.host,
      priority: 2
    });
  } catch (e) {
    console.error('Watcher: notification failed', e);
  }
  if (settings.ntfyUrl) {
    try {
      const r = await Ntfy.send(settings.ntfyUrl, {
        title,
        message,
        click: w.url,
        priority: 4,
        tags: [c.dir === 'down' ? 'arrow_down' : 'arrow_up']
      });
      if (!r.ok) console.error('Watcher: phone push failed:', r.error);
    } catch (e) {
      console.error('Watcher: phone push failed', e);
    }
  }
}

async function testNtfy(rawUrl) {
  const parsed = Ntfy.parseInput(rawUrl);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  if (parsed.empty) return { ok: false, error: 'Enter a topic first' };
  return Ntfy.send(parsed.url, {
    title: 'Watcher — Price test',
    message: 'Phone push is working. Price changes will arrive here.',
    priority: 3,
    tags: ['white_check_mark']
  });
}

let chain = Promise.resolve();
function enqueue(task) {
  const run = chain.then(task, task);
  chain = run.then(() => {}, () => {});
  return run;
}

async function checkAll() {
  const watches = await getWatches();
  for (const w of watches) {
    await checkOne(w.id);
    await sleep(350 + Math.floor(Math.random() * 450));
  }
}

/* ------------------------------------------------------------------ events */

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm().catch(console.error);
  getWatches().then(updateBadge).catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm().catch(console.error);
  getWatches().then(updateBadge).catch(console.error);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== TICK) return;
  enqueue(() => checkAll()).catch((e) => console.error('Watcher: tick failed', e));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORE_KEY]) updateBadge(changes[STORE_KEY].newValue || []);
});

chrome.notifications.onClicked.addListener(async (notifId) => {
  if (!notifId.startsWith('watch:')) return;
  chrome.notifications.clear(notifId);
  const watchId = notifId.split(':')[1];
  const watches = await getWatches();
  const w = watches.find((x) => x.id === watchId);
  if (!w) return;
  try {
    const tabs = await chrome.tabs.query({ url: w.url });
    if (tabs.length && tabs[0].id != null) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId != null) await chrome.windows.update(tabs[0].windowId, { focused: true });
      return;
    }
  } catch (e) { /* fall through to opening a new tab */ }
  chrome.tabs.create({ url: w.url }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'saveWatch') {
    saveWatch(msg.payload)
      .then((id) => sendResponse({ ok: true, id }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'checkNow') {
    (async () => {
      if (msg.id) await enqueue(() => checkOne(msg.id));
      else await enqueue(() => checkAll());
      sendResponse({ ok: true });
    })().catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'settingsChanged') {
    ensureAlarm()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'testNtfy') {
    testNtfy(msg.url)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
});
