/* Watcher — Price · popup controller. */
(function () {
  'use strict';
  const { formatPrice } = window.WatcherPrice;
  const Ntfy = window.WatcherNtfy;

  const $ = (id) => document.getElementById(id);
  const els = {
    list: $('list'),
    empty: $('empty'),
    pick: $('pick'),
    checkAll: $('checkAll'),
    interval: $('interval'),
    notify: $('notify'),
    ntfy: $('ntfy'),
    ntfyTest: $('ntfyTest'),
    toast: $('toast')
  };

  const INTERVALS = [1, 5, 15, 30, 60];
  const state = {
    watches: [],
    settings: { intervalMin: 5, notify: true, ntfyUrl: '' },
    activeTab: undefined,
    busy: new Set(),
    checkingAll: false
  };

  /* ---------------------------------------------------------------- helpers */
  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function rel(ts) {
    if (!ts) return 'never';
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return m + 'm ago';
    const hrs = Math.round(m / 60);
    if (hrs < 24) return hrs + 'h ago';
    return Math.round(hrs / 24) + 'd ago';
  }

  let toastTimer = 0;
  function toast(msg, kind) {
    els.toast.textContent = msg;
    els.toast.className = 'toast ' + (kind || 'info');
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 3800);
  }

  function settingsWithDefaults(s) {
    return { intervalMin: 5, notify: true, ntfyUrl: '', ...(s || {}) };
  }

  /* ----------------------------------------------------------------- render */
  function statusLine(w) {
    const last = formatPrice(w.value, w.currency);
    if (w.status === 'ok' || !w.status) return 'Checked ' + rel(w.lastCheckedAt);
    const n = w.misses || 1;
    if (w.status === 'no-price') return 'Price text not recognised (' + n + '\u00d7) \u00b7 keeping ' + last;
    if (w.status === 'load-timeout') return 'Page did not load (' + n + '\u00d7) \u00b7 keeping ' + last;
    if (w.status === 'error') return 'Check failed (' + n + '\u00d7) \u00b7 keeping ' + last;
    return 'Price not found (' + n + '\u00d7) \u00b7 keeping ' + last;
  }

  function cardFor(w) {
    const card = h('article', 'watch');

    const head = h('div', 'w-head');
    const title = h('a', 'w-title', w.title || w.host);
    title.href = w.url;
    title.title = w.url;
    title.addEventListener('click', (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: w.url });
    });
    head.append(title, h('span', 'w-host', w.host));

    const priceRow = h('div', 'w-price-row');
    priceRow.append(h('span', 'w-price', formatPrice(w.value, w.currency)));
    const c = w.lastChange;
    if (c) {
      const amount = formatPrice(Math.abs(c.to - c.from), w.currency);
      const pct = c.pct == null ? '' : ' (' + (c.pct > 0 ? '+' : '') + c.pct.toFixed(1) + '%)';
      const badge = h('span', 'w-badge ' + c.dir, (c.dir === 'down' ? '\u25bc ' : '\u25b2 ') + amount + pct);
      badge.title = (c.dir === 'down' ? 'Down from ' : 'Up from ') + formatPrice(c.from, w.currency);
      priceRow.append(badge);
    }

    const sub = h('div', 'w-sub');
    if (c) {
      sub.textContent = (c.dir === 'down' ? 'Dropped from ' : 'Rose from ') + formatPrice(c.from, w.currency) + ' \u00b7 ' + rel(c.at);
    } else {
      sub.textContent = 'No change yet \u00b7 watching since ' + rel(w.firstSeenAt || w.createdAt);
    }

    const meta = h('div', 'w-meta');
    const status = h('div', 'w-status');
    const ok = !w.status || w.status === 'ok';
    status.append(h('span', 'dot ' + (ok ? 'ok' : 'warn')), h('span', 'status-text', statusLine(w)));
    status.title = w.status === 'ok' ? 'Last checked ' + rel(w.lastCheckedAt) : (w.lastError || statusLine(w));

    const actions = h('div', 'w-actions');
    const checking = state.busy.has(w.id);
    const checkBtn = h('button', 'mini', checking ? 'Checking\u2026' : 'Check');
    checkBtn.type = 'button';
    checkBtn.disabled = checking;
    checkBtn.addEventListener('click', () => checkOne(w.id));
    const delBtn = h('button', 'mini ghost', 'Remove');
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => removeWatch(w.id));
    actions.append(checkBtn, delBtn);

    meta.append(status, actions);
    card.append(head, priceRow, sub, meta);
    return card;
  }

  function render() {
    // settings controls
    const iv = String(state.settings.intervalMin);
    if (!Array.from(els.interval.options).some((o) => o.value === iv)) {
      const opt = document.createElement('option');
      opt.value = iv;
      opt.textContent = iv + ' minutes';
      els.interval.append(opt);
    }
    els.interval.value = iv;
    els.notify.checked = state.settings.notify !== false;
    if (document.activeElement !== els.ntfy) els.ntfy.value = state.settings.ntfyUrl || '';

    // list
    els.empty.hidden = state.watches.length > 0;
    els.list.hidden = state.watches.length === 0;
    const frag = document.createDocumentFragment();
    for (const w of state.watches) frag.append(cardFor(w));
    els.list.replaceChildren(frag);

    els.checkAll.disabled = state.checkingAll || state.watches.length === 0;
    els.checkAll.textContent = state.checkingAll ? 'Checking\u2026' : 'Check all';
  }

  /* ---------------------------------------------------------------- actions */
  async function checkOne(id) {
    if (state.busy.has(id)) return;
    state.busy.add(id);
    render();
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'checkNow', id });
      if (!resp || !resp.ok) toast('Check failed: ' + ((resp && resp.error) || 'unknown error'), 'error');
    } catch (e) {
      toast('Check failed: ' + ((e && e.message) || e), 'error');
    } finally {
      state.busy.delete(id);
      render();
    }
  }

  async function checkAll() {
    if (state.checkingAll || !state.watches.length) return;
    state.checkingAll = true;
    render();
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'checkNow' });
      if (!resp || !resp.ok) toast('Check failed: ' + ((resp && resp.error) || 'unknown error'), 'error');
    } catch (e) {
      toast('Check failed: ' + ((e && e.message) || e), 'error');
    } finally {
      state.checkingAll = false;
      render();
    }
  }

  async function removeWatch(id) {
    try {
      const o = await chrome.storage.local.get('watches');
      const cur = Array.isArray(o.watches) ? o.watches : [];
      await chrome.storage.local.set({ watches: cur.filter((w) => w.id !== id) });
    } catch (e) {
      toast('Could not remove: ' + ((e && e.message) || e), 'error');
    }
  }

  async function patchSettings(patch) {
    try {
      const o = await chrome.storage.local.get('settings');
      const next = { ...settingsWithDefaults(o.settings), ...patch };
      await chrome.storage.local.set({ settings: next });
      chrome.runtime.sendMessage({ type: 'settingsChanged' }).catch(() => {});
    } catch (e) {
      toast('Could not save settings', 'error');
    }
  }

  async function saveNtfyInput() {
    const parsed = Ntfy.parseInput(els.ntfy.value);
    if (!parsed.ok) {
      toast(parsed.error, 'error');
      return null;
    }
    const url = parsed.empty ? '' : parsed.url;
    els.ntfy.value = url;
    if (url !== (state.settings.ntfyUrl || '')) await patchSettings({ ntfyUrl: url });
    return parsed;
  }

  async function sendTestPush() {
    if (els.ntfyTest.disabled) return;
    const parsed = Ntfy.parseInput(els.ntfy.value);
    if (!parsed.ok) {
      toast(parsed.error, 'error');
      els.ntfy.focus();
      return;
    }
    if (parsed.empty) {
      toast('Enter your ntfy topic first', 'warn');
      els.ntfy.focus();
      return;
    }
    els.ntfy.value = parsed.url;
    if (parsed.url !== (state.settings.ntfyUrl || '')) await patchSettings({ ntfyUrl: parsed.url });
    els.ntfyTest.disabled = true;
    els.ntfyTest.textContent = 'Sending\u2026';
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'testNtfy', url: parsed.url });
      if (resp && resp.ok) toast('Test push sent \u2014 check your phone', 'ok');
      else toast('Push failed: ' + ((resp && resp.error) || 'unknown error'), 'error');
    } catch (e) {
      toast('Push failed: ' + ((e && e.message) || e), 'error');
    } finally {
      els.ntfyTest.disabled = false;
      els.ntfyTest.textContent = 'Send test';
    }
  }

  function pickHandler() {
    const canUse = (tab) => tab && tab.id != null && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url);

    return async () => {
      // Resolve the tab without awaiting whenever possible, so the click still counts as a user gesture.
      let tab = state.activeTab;
      if (!tab) {
        try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch (e) { tab = null; }
      }
      if (!canUse(tab)) {
        toast('Open a normal product page (http/https), then click the button again.', 'warn');
        return;
      }
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['price-core.js', 'picker.js'] });
        window.close();
      } catch (e) {
        toast('Cannot run on this page: ' + ((e && e.message) || e), 'error');
      }
    };
  }

  /* ------------------------------------------------------------------ wiring */
  els.pick.addEventListener('click', pickHandler());
  els.checkAll.addEventListener('click', checkAll);
  els.interval.addEventListener('change', () => patchSettings({ intervalMin: Number(els.interval.value) }));
  els.notify.addEventListener('change', () => patchSettings({ notify: els.notify.checked }));
  els.ntfy.addEventListener('change', () => { saveNtfyInput(); });
  els.ntfy.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); els.ntfy.blur(); }
  });
  els.ntfyTest.addEventListener('click', sendTestPush);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.watches) {
      state.watches = Array.isArray(changes.watches.newValue) ? changes.watches.newValue : [];
      render();
    }
    if (changes.settings) {
      state.settings = settingsWithDefaults(changes.settings.newValue);
      render();
    }
  });

  // Relative timestamps ("Checked 2m ago") stay fresh while the popup is open.
  setInterval(() => { if (!document.hidden) render(); }, 30000);

  (async function init() {
    try {
      const o = await chrome.storage.local.get(['watches', 'settings']);
      state.watches = Array.isArray(o.watches) ? o.watches : [];
      state.settings = settingsWithDefaults(o.settings);
    } catch (e) {
      toast('Could not load watches', 'error');
    }
    render();
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      state.activeTab = tab || null;
    } catch (e) {
      state.activeTab = null;
    }
  })();
})();
