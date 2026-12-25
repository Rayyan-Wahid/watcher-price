/* Watcher — Price · element picker.
   Injected into the active tab (after price-core.js). Hover a price, click it, done.
   Esc cancels. Everything is inline-styled and pointer-events:none so the page is untouched. */
(function () {
  'use strict';
  if (window.__watcherPickActive) return;
  const WP = globalThis.WatcherPrice;
  if (!WP) return;

  const Z = 2147483647;
  const norm = WP.normalizeText;
  const fmt = WP.formatPrice;
  const PARSE_OPTS = { rsCurrency: WP.rsCurrencyForHost(location.hostname) };
  const MAX_TEXT = 100;
  const MAX_UP = 5;

  window.__watcherPickActive = true;

  /* ------------------------------------------------------------------- UI */
  const layer = document.createElement('div');
  layer.id = '__watcher_pick_layer';
  layer.style.cssText = 'position:fixed;inset:0;z-index:' + Z + ';pointer-events:none;';

  const box = document.createElement('div');
  box.id = '__watcher_pick_box';
  box.style.cssText = 'position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px solid #1a73e8;background:rgba(26,115,232,.10);border-radius:2px;';

  const tip = document.createElement('div');
  tip.id = '__watcher_pick_tip';
  tip.style.cssText = 'position:fixed;display:none;pointer-events:none;max-width:320px;padding:4px 8px;border-radius:4px 4px 4px 0;background:#202124;color:#fff;font:500 12px/1.35 "Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,.28);';

  const banner = document.createElement('div');
  banner.id = '__watcher_pick_banner';
  banner.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);pointer-events:none;display:flex;align-items:center;gap:8px;padding:6px 12px;border-radius:4px;background:#fff;border:1px solid #dadce0;color:#202124;font:500 12px/1.35 "Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,.14);';
  const bannerMain = document.createElement('span');
  bannerMain.textContent = 'Click the price you want to watch';
  const bannerDot = document.createElement('span');
  bannerDot.textContent = '\u00b7';
  bannerDot.style.color = '#9aa0a6';
  const bannerEsc = document.createElement('span');
  bannerEsc.textContent = 'Esc to cancel';
  bannerEsc.style.color = '#5f6368';
  bannerEsc.style.fontWeight = '400';
  banner.append(bannerMain, bannerDot, bannerEsc);

  layer.append(box, tip, banner);
  document.documentElement.appendChild(layer);

  const TOAST_BG = '#202124';
  let toastTimer = 0;
  function toast(msg, kind) {
    let t = document.getElementById('__watcher_pick_toast');
    if (!t) {
      t = document.createElement('div');
      t.id = '__watcher_pick_toast';
      document.documentElement.appendChild(t);
    }
    t.textContent = msg;
    t.dataset.kind = kind || 'info';
    t.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:' + Z + ';pointer-events:none;padding:8px 14px;border-radius:4px;color:#fff;font:500 12.5px/1.4 "Segoe UI",system-ui,-apple-system,Roboto,Arial,sans-serif;box-shadow:0 2px 6px rgba(0,0,0,.22);max-width:min(540px,90vw);text-align:center;background:' + TOAST_BG + ';';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.remove(); }, kind === 'error' ? 4500 : 3200);
  }

  /* ------------------------------------------------------------- selection */
  let current = null;
  let lastX = 0;
  let lastY = 0;
  let hasLast = false;
  let raf = 0;

  // Walk up from the hovered node to the deepest ancestor whose text parses as a price.
  // Prefer an ancestor that carries a currency symbol (split "$" + "249.00" markup).
  function findPriceElement(start) {
    if (!start || start.nodeType !== 1) return null;
    let el = start;
    let fallback = null;
    for (let depth = 0; el && depth <= MAX_UP && el !== document.body && el !== document.documentElement; depth++, el = el.parentElement) {
      if (el.id === '__watcher_pick_layer' || (el.closest && el.closest('#__watcher_pick_layer'))) return null;
      const text = norm(el.innerText || el.textContent);
      if (!text || text.length > MAX_TEXT) break;
      const price = WP.parsePrice(text, PARSE_OPTS);
      if (price) {
        if (!fallback) fallback = { el, price, text };
        if (price.currency) return { el, price, text };
      }
    }
    return fallback;
  }

  function placeTipNear(x, y) {
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = x + 14;
    if (left + tw > window.innerWidth - 6) left = x - tw - 14;
    if (left < 6) left = 6;
    let top = y + 18;
    if (top + th > window.innerHeight - 6) top = y - th - 10;
    if (top < 6) top = 6;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function update(x, y) {
    const raw = document.elementFromPoint(x, y);
    const found = raw ? findPriceElement(raw) : null;
    current = found;
    if (!found) {
      box.style.display = 'none';
      tip.style.display = 'block';
      tip.textContent = 'No price here — aim at the price number';
      placeTipNear(x, y);
      return;
    }
    const r = found.el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = Math.max(r.width, 2) + 'px';
    box.style.height = Math.max(r.height, 2) + 'px';

    tip.style.display = 'block';
    tip.textContent = 'Watch ';
    const shown = document.createElement('b');
    shown.textContent = fmt(found.price.value, found.price.currency);
    tip.append(shown);
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let top = r.top - th - 8;
    if (top < 4) top = Math.min(window.innerHeight - th - 4, r.bottom + 8);
    let left = r.left;
    if (left + tw > window.innerWidth - 6) left = window.innerWidth - tw - 6;
    if (left < 6) left = 6;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function scheduleUpdate() {
    if (raf || !hasLast) return;
    raf = requestAnimationFrame(() => { raf = 0; update(lastX, lastY); });
  }

  /* -------------------------------------------------------------- locators */
  function cssAttr(v) {
    return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function buildStructuralPath(el, anchorEl) {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
      if (anchorEl && cur === anchorEl) break;
      const tag = cur.tagName.toLowerCase();
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + idx + ')');
      cur = cur.parentElement;
    }
    if (anchorEl) return '#' + CSS.escape(anchorEl.id) + (parts.length ? ' > ' + parts.join(' > ') : '');
    return 'body' + (parts.length ? ' > ' + parts.join(' > ') : '');
  }

  function closestIdAncestor(el) {
    let cur = el.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.id && !/\s/.test(cur.id)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function buildLocator(el) {
    const cands = [];
    if (el.id && !/\s/.test(el.id)) cands.push('#' + CSS.escape(el.id));

    const attrs = ['data-testid', 'data-test', 'data-qa', 'data-cy', 'itemprop', 'aria-label', 'name'];
    const tag = el.tagName.toLowerCase();
    for (const attr of attrs) {
      const v = el.getAttribute(attr);
      if (!v || v.length > 80) continue;
      const sel = tag + '[' + attr + '="' + cssAttr(v) + '"]';
      try {
        if (document.querySelectorAll(sel).length === 1) cands.push(sel);
      } catch (e) { /* skip invalid selector */ }
    }

    cands.push(buildStructuralPath(el, null));
    const anchor = closestIdAncestor(el);
    if (anchor) cands.push(buildStructuralPath(el, anchor));

    return {
      candidates: Array.from(new Set(cands)),
      sample: { tag, id: el.id || null, text: norm(el.innerText || el.textContent).slice(0, 80) }
    };
  }

  /* ---------------------------------------------------------------- events */
  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }

  function onMove(e) {
    lastX = e.clientX;
    lastY = e.clientY;
    hasLast = true;
    scheduleUpdate();
  }

  function onScrollOrResize() {
    scheduleUpdate();
  }

  function onMouseDown(e) {
    swallow(e);
  }

  function onClick(e) {
    swallow(e);
    if (!current) {
      toast('That is not a price — click directly on the price number', 'warn');
      return;
    }
    const picked = { el: current.el, price: current.price };
    stop();

    const locator = buildLocator(picked.el);
    const text = norm(picked.el.innerText || picked.el.textContent).slice(0, 120);
    try {
      chrome.runtime.sendMessage({
        type: 'saveWatch',
        payload: {
          url: location.href,
          title: document.title,
          locator,
          price: { value: picked.price.value, currency: picked.price.currency },
          text
        }
      }, (resp) => {
        const err = chrome.runtime.lastError;
        if (err || !resp || !resp.ok) {
          toast('Could not save watch: ' + ((resp && resp.error) || (err && err.message) || 'unknown error'), 'error');
        } else {
          toast('Watching ' + fmt(picked.price.value, picked.price.currency) + " — you'll be notified when it changes", 'ok');
        }
      });
    } catch (e) {
      toast('Could not reach the extension. Reload the page and try again.', 'error');
    }
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape') return;
    swallow(e);
    stop();
    toast('Picker cancelled — nothing was watched', 'info');
  }

  const CAPTURE = true;
  const PASSIVE = { capture: true, passive: true };

  function onAux(e) { swallow(e); }

  function stop() {
    window.removeEventListener('mousemove', onMove, CAPTURE);
    window.removeEventListener('mousedown', onMouseDown, CAPTURE);
    window.removeEventListener('click', onClick, CAPTURE);
    window.removeEventListener('auxclick', onAux, CAPTURE);
    window.removeEventListener('keydown', onKeyDown, CAPTURE);
    window.removeEventListener('scroll', onScrollOrResize, PASSIVE);
    window.removeEventListener('resize', onScrollOrResize, CAPTURE);
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    layer.remove();
    current = null;
    window.__watcherPickActive = false;
  }

  window.addEventListener('mousemove', onMove, PASSIVE);
  window.addEventListener('mousedown', onMouseDown, CAPTURE);
  window.addEventListener('click', onClick, CAPTURE);
  window.addEventListener('auxclick', onAux, CAPTURE);
  window.addEventListener('keydown', onKeyDown, CAPTURE);
  window.addEventListener('scroll', onScrollOrResize, PASSIVE);
  window.addEventListener('resize', onScrollOrResize, CAPTURE);
})();
