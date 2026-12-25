import test from 'node:test';
import assert from 'node:assert/strict';
import '../price-core.js';
import '../ntfy-core.js';

const { parsePrice, formatPrice, normalizeText, rsCurrencyForHost } = globalThis.WatcherPrice;
const { parseInput: parseNtfy, send: sendNtfy } = globalThis.WatcherNtfy;
const pick = (r) => r && [r.value, r.currency];

test('parses simple and grouped prices with the right currency', () => {
  const cases = [
    ['$249.00', 249, 'USD'],
    ['$1,299.00', 1299, 'USD'],
    ['$ 1,234', 1234, 'USD'],
    ['€1.299,00', 1299, 'EUR'],
    ['1 299,00 €', 1299, 'EUR'],
    ['1\u00a0299,00 €', 1299, 'EUR'],
    ['€ 1.234.567,89', 1234567.89, 'EUR'],
    ['£99.99', 99.99, 'GBP'],
    ['199,90 zł', 199.9, 'PLN'],
    ['₹1,499', 1499, 'INR'],
    ['JPY 12,800', 12800, 'JPY'],
    ['12.800,00 kr', 12800, 'SEK'],
    ['CA$249.00', 249, 'CAD'],
    ['US$ 249', 249, 'USD'],
    ['249.00 USD', 249, 'USD'],
    ['PKR 3,990', 3990, 'PKR'],
    ['$0.00', 0, 'USD'],
    ['Only 249', 249, null]
  ];
  for (const [input, value, currency] of cases) {
    const got = parsePrice(input);
    assert.ok(got, `expected a parse for ${JSON.stringify(input)}`);
    assert.equal(got.value, value, `value for ${JSON.stringify(input)}`);
    assert.equal(got.currency, currency, `currency for ${JSON.stringify(input)}`);
  }
});

test('prefers the number that carries a currency inside noisy text', () => {
  const got = parsePrice('Sale 20% off $249.00');
  assert.deepEqual([got.value, got.currency], [249, 'USD']);
});

test('number tokens: thousands vs decimals', () => {
  assert.equal(parsePrice('12,345').value, 12345);
  assert.equal(parsePrice('99,90').value, 99.9);
  assert.equal(parsePrice('1.299').value, 1299);
  assert.equal(parsePrice('0.99').value, 0.99);
  assert.equal(parsePrice('1,299,000').value, 1299000);
});

test('first price wins when an element holds several', () => {
  const got = parsePrice('$249.00 $199.00');
  assert.equal(got.value, 249);
});

test('returns null when there is no price', () => {
  for (const input of ['', 'In stock', 'Add to cart', null, undefined, 'Out of stock', '★★★★★']) {
    assert.equal(parsePrice(input), null, `no price in ${JSON.stringify(input)}`);
  }
});

test('ignores numbers glued to letters (SKUs)', () => {
  assert.equal(parsePrice('SKU AB123456'), null);
});

test('normalizes whitespace and zero-width characters', () => {
  assert.equal(normalizeText('  $249.00\u00a0 \n in stock '), '$249.00 in stock');
  assert.equal(normalizeText('$24\u200b9.00'), '$249.00');
});

test('Rs is resolved from the site region; explicit ISO codes win', () => {
  assert.deepEqual(pick(parsePrice('Rs.3,990', { rsCurrency: 'PKR' })), [3990, 'PKR']);
  assert.deepEqual(pick(parsePrice('Rs. 1,499', { rsCurrency: 'INR' })), [1499, 'INR']);
  assert.deepEqual(pick(parsePrice('Rs. 1,499')), [1499, null]);
  assert.deepEqual(pick(parsePrice('Rs. 3,990 PKR')), [3990, 'PKR']);
  assert.deepEqual(pick(parsePrice('PKR 3,990')), [3990, 'PKR']);
  assert.equal(rsCurrencyForHost('sapphireonline.pk'), 'PKR');
  assert.equal(rsCurrencyForHost('shop.example.in'), 'INR');
  assert.equal(rsCurrencyForHost('example.com'), null);
  assert.match(formatPrice(3990, 'PKR'), /3,990/);
});

test('formats prices and falls back for unknown currency', () => {
  assert.match(formatPrice(199, 'USD'), /199/);
  assert.match(formatPrice(199, 'EUR'), /199/);
  assert.match(formatPrice(199.5, null), /199[.,]5/);
  assert.equal(formatPrice(NaN, 'USD'), '—');
});

test('ntfy input accepts a bare topic, ntfy.sh URL, or self-hosted URL', () => {
  assert.deepEqual(parseNtfy(''), { ok: true, empty: true, server: '', topic: '', url: '' });
  assert.deepEqual(parseNtfy('   '), { ok: true, empty: true, server: '', topic: '', url: '' });
  const bare = parseNtfy('  watcher-price-abc_1 ');
  assert.equal(bare.ok, true);
  assert.equal(bare.empty, false);
  assert.equal(bare.server, 'https://ntfy.sh');
  assert.equal(bare.topic, 'watcher-price-abc_1');
  assert.equal(bare.url, 'https://ntfy.sh/watcher-price-abc_1');
  assert.equal(parseNtfy('ntfy.sh/foo-2').url, 'https://ntfy.sh/foo-2');
  assert.equal(parseNtfy('https://ntfy.sh/foo-2').url, 'https://ntfy.sh/foo-2');
  const self = parseNtfy('http://127.0.0.1:8080/foo-2');
  assert.equal(self.server, 'http://127.0.0.1:8080');
  assert.equal(self.topic, 'foo-2');
  assert.equal(self.url, 'http://127.0.0.1:8080/foo-2');
});

test('ntfy input rejects empty URLs, bad characters and overlong topics', () => {
  for (const bad of ['https://ntfy.sh/', 'bad topic', 'foo/bar', 'a'.repeat(65), 'tab\tname']) {
    const r = parseNtfy(bad);
    assert.equal(r.ok, false, `expected rejection for ${JSON.stringify(bad)}`);
    assert.ok(r.error);
  }
});

test('ntfy send posts JSON to the server root', async () => {
  let captured = null;
  const fakeFetch = async (url, opts) => {
    captured = { url, opts };
    return { ok: true, status: 200, text: async () => '' };
  };
  const r = await sendNtfy('mytopic', {
    title: 'Price dropped: $249.00 → $199.00',
    message: 'Test Shirt (-20.1%)',
    click: 'https://shop.test/product',
    priority: 4,
    tags: ['arrow_down']
  }, fakeFetch);
  assert.deepEqual(r, { ok: true });
  assert.equal(captured.url, 'https://ntfy.sh/');
  assert.equal(captured.opts.method, 'POST');
  assert.equal(captured.opts.headers['Content-Type'], 'application/json');
  assert.equal(captured.opts.headers.Cache, 'no');
  assert.ok(captured.opts.signal);
  const body = JSON.parse(captured.opts.body);
  assert.equal(body.topic, 'mytopic');
  assert.equal(body.title, 'Price dropped: $249.00 → $199.00');
  assert.equal(body.message, 'Test Shirt (-20.1%)');
  assert.equal(body.click, 'https://shop.test/product');
  assert.equal(body.priority, 4);
  assert.deepEqual(body.tags, ['arrow_down']);

  const self = await sendNtfy('http://127.0.0.1:8080/self-topic', { title: 'T', message: 'M' }, fakeFetch);
  assert.deepEqual(self, { ok: true });
  assert.equal(captured.url, 'http://127.0.0.1:8080/');
  assert.equal(JSON.parse(captured.opts.body).topic, 'self-topic');
  assert.equal(JSON.parse(captured.opts.body).priority, 3);
});

test('ntfy send reports HTTP and network failures', async () => {
  const reject = await sendNtfy('mytopic', { title: 'T', message: 'M' }, async () => ({
    ok: false, status: 403, text: async () => '{"error":"forbidden"}'
  }));
  assert.equal(reject.ok, false);
  assert.equal(reject.status, 403);
  assert.match(reject.error, /HTTP 403: forbidden/);

  const down = await sendNtfy('mytopic', { title: 'T', message: 'M' }, async () => { throw new Error('offline'); });
  assert.equal(down.ok, false);
  assert.match(down.error, /Network error: offline/);

  const empty = await sendNtfy('', { title: 'T', message: 'M' }, async () => { throw new Error('should not fetch'); });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /No push topic/);
});
