/* Watcher — shared price parsing and formatting.
   Loaded in the service worker (importScripts), the popup, and injected pages.
   No dependencies. Exposes globalThis.WatcherPrice = { parsePrice, formatPrice, normalizeText }. */
(function (root) {
  'use strict';

  // Longest / most specific symbols first so "CA$" wins over "$", "US$" over "$".
  const SYMBOLS = [
    ['US$', 'USD'], ['CA$', 'CAD'], ['AU$', 'AUD'], ['NZ$', 'NZD'], ['HK$', 'HKD'],
    ['MX$', 'MXN'], ['NT$', 'TWD'], ['R$', 'BRL'], ['S$', 'SGD'], ['A$', 'AUD'], ['C$', 'CAD'],
    ['CHF', 'CHF'], ['zł', 'PLN'], ['Kč', 'CZK'], ['RM', 'MYR'],
    ['Rp', 'IDR'], ['kr', 'SEK'],
    ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['￥', 'JPY'], ['₹', 'INR'],
    ['₩', 'KRW'], ['₽', 'RUB'], ['₺', 'TRY'], ['₫', 'VND'], ['฿', 'THB'], ['₱', 'PHP'],
    ['₪', 'ILS'], ['₴', 'UAH'], ['₦', 'NGN'], ['৳', 'BDT']
  ];

  // "Rs" is used by several countries; resolve it from the site's country TLD (or explicit ISO code).
  const RS_SYMBOLS = ['Rs.', 'Rs', '₨'];

  const CODES = [
    'USD', 'EUR', 'GBP', 'JPY', 'CNY', 'INR', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK',
    'PLN', 'CZK', 'HUF', 'RON', 'BGN', 'BRL', 'MXN', 'ARS', 'CLP', 'COP', 'PEN', 'SGD', 'HKD',
    'TWD', 'KRW', 'THB', 'PHP', 'IDR', 'MYR', 'VND', 'TRY', 'RUB', 'UAH', 'ILS', 'AED', 'SAR',
    'QAR', 'KWD', 'EGP', 'NGN', 'ZAR', 'BDT', 'PKR', 'LKR', 'NPR'
  ];

  function rsCurrencyForHost(host) {
    const h = String(host || '').toLowerCase();
    if (h.endsWith('.pk')) return 'PKR';
    if (h.endsWith('.in')) return 'INR';
    if (h.endsWith('.lk')) return 'LKR';
    if (h.endsWith('.np')) return 'NPR';
    return null;
  }

  function normalizeText(s) {
    return String(s == null ? '' : s)
      .replace(/[\u00a0\u202f\u2009\u2007]/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function detectCurrency(prefix, suffix, opts) {
    const p = prefix.replace(/\s+/g, ' ').trim();
    const s = suffix.replace(/\s+/g, ' ').trim();
    // 1. Explicit ISO code next to the number ("PKR 3,990", "3,990 PKR").
    const before = p.match(/(?:^|[^A-Za-z])([A-Z]{3})$/);
    if (before && CODES.indexOf(before[1]) !== -1) return before[1];
    const after = s.match(/^([A-Z]{3})(?![A-Za-z])/);
    if (after && CODES.indexOf(after[1]) !== -1) return after[1];
    // 2. Unambiguous symbols, most specific first so "CA$" beats "$".
    for (let i = 0; i < SYMBOLS.length; i++) {
      if (p.endsWith(SYMBOLS[i][0]) || s.startsWith(SYMBOLS[i][0])) return SYMBOLS[i][1];
    }
    // 3. "Rs" / "₨": region-dependent.
    for (let i = 0; i < RS_SYMBOLS.length; i++) {
      if (p.endsWith(RS_SYMBOLS[i]) || s.startsWith(RS_SYMBOLS[i])) return (opts && opts.rsCurrency) || null;
    }
    return null;
  }

  function parseNumberToken(raw) {
    const t = String(raw).replace(/[ \u00a0\u202f]/g, '');
    const lastSep = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'));
    if (lastSep === -1) return Number(t);
    const frac = t.slice(lastSep + 1);
    const sep = t[lastSep];
    const other = sep === ',' ? '.' : ',';
    const intPart = t.slice(0, lastSep).split(other).join('');
    if (frac.length === 3) return Number(t.replace(/[.,]/g, '')); // thousands grouping: 1,299,000
    return Number(intPart + '.' + frac);                          // decimal: 99,90 -> 99.90
  }

  // A number not glued to letters/digits: "1,299.00", "1.299,00", "1 299,00", "249", "99,90".
  const NUM_RE = /(?<![\p{L}\d.,])(?:\d{1,3}(?:[ ,.]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d)/gu;

  function parsePrice(input, opts) {
    if (input == null) return null;
    const text = String(input)
      .replace(/[\u00a0\u202f\u2009\u2007]/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\bRs\.(?=\s*\d)/g, 'Rs '); // "Rs.3,990" -> "Rs 3,990" so the number isn't glued to a dot
    const tokens = [];
    NUM_RE.lastIndex = 0;
    let m;
    while ((m = NUM_RE.exec(text)) !== null) {
      tokens.push({ raw: m[0], index: m.index, end: m.index + m[0].length });
    }
    if (!tokens.length) return null;

    const parsed = [];
    for (let i = 0; i < tokens.length; i++) {
      const tk = tokens[i];
      const prevEnd = i === 0 ? 0 : tokens[i - 1].end;
      const nextStart = i === tokens.length - 1 ? text.length : tokens[i + 1].index;
      const prefix = text.slice(Math.max(prevEnd, tk.index - 16), tk.index);
      const suffix = text.slice(tk.end, Math.min(nextStart, tk.end + 16));
      const value = parseNumberToken(tk.raw);
      if (!Number.isFinite(value) || value < 0) continue;
      parsed.push({ raw: tk.raw, value, currency: detectCurrency(prefix, suffix, opts) });
    }
    if (!parsed.length) return null;

    // Prefer the first number that actually carries a currency; else the first number.
    let chosen = parsed[0];
    for (let i = 0; i < parsed.length; i++) {
      if (parsed[i].currency) { chosen = parsed[i]; break; }
    }
    return {
      value: Math.round((chosen.value + Number.EPSILON) * 100) / 100,
      currency: chosen.currency || null,
      raw: chosen.raw
    };
  }

  function formatPrice(value, currency) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    if (currency) {
      try {
        return new Intl.NumberFormat(undefined, {
          style: 'currency', currency, currencyDisplay: 'symbol'
        }).format(value);
      } catch (e) { /* fall through */ }
    }
    return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  root.WatcherPrice = { parsePrice, formatPrice, normalizeText, rsCurrencyForHost };
})(typeof globalThis !== 'undefined' ? globalThis : self);
