/* Local demo page for manually testing Watcher — Price.
   Run:  node demo/server.mjs   →  http://127.0.0.1:8787
   The price is kept in server state, so the extension's checker tab reads the new value
   after you pick it in the popup and press Check. Nothing leaves this machine. */
import http from 'node:http';

const PORT = Number(process.env.PORT) || 8787;
const ALLOWED = [199, 249, 319];
let price = 249;

const money = (n) => '$' + Number(n).toFixed(2);
const row = (n, label) => `
  <form method="post" action="/set" style="display:inline">
    <button name="price" value="${n}"${price === n ? ' disabled' : ''}
      style="height:32px;padding:0 12px;margin:0 8px 8px 0;border:1px solid ${price === n ? '#dadce0' : '#1a73e8'};border-radius:4px;background:${price === n ? '#ffffff' : 'transparent'};color:${price === n ? '#9aa0a6' : '#1a73e8'};font:600 12.5px 'Segoe UI',system-ui,-apple-system,Roboto,Arial,sans-serif;cursor:${price === n ? 'default' : 'pointer'}">${label}</button>
  </form>`;

function page() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Linen Shirt — Demo Store</title>
</head>
<body style="margin:0;background:#ffffff;color:#202124;font:14px/1.45 'Segoe UI',system-ui,-apple-system,Roboto,Arial,sans-serif">
  <div style="display:flex;align-items:center;justify-content:space-between;height:44px;padding:0 24px;border-bottom:1px solid #dadce0">
    <strong style="font-size:13px">Demo Store</strong>
    <span style="color:#5f6368;font-size:12px">Local test page · 127.0.0.1</span>
  </div>
  <main style="display:flex;gap:32px;padding:40px 56px;max-width:900px">
    <div style="flex:0 0 240px;height:280px;background:#f1f3f4;border:1px solid #e8eaed;display:grid;place-items:center;color:#80868b;font-size:12px">Product image</div>
    <div style="padding-top:6px;min-width:0">
      <h1 style="margin:0 0 4px;font-size:24px;font-weight:600">Linen Shirt</h1>
      <p style="margin:0 0 18px;color:#5f6368">Soft cotton, regular fit.</p>
      <p id="product-price" data-testid="price" style="margin:0 0 18px;font-size:30px;font-weight:600;letter-spacing:-.01em">$${price.toFixed(2)}</p>
      <p style="margin:0 0 8px;color:#5f6368;font-size:12px">Change the price, then press <b style="color:#202124">Check</b> in the Watcher popup:</p>
      <div>
        ${row(199, 'Set price to $199.00')}
        ${row(249, 'Set price to $249.00')}
        ${row(319, 'Set price to $319.00')}
      </div>
    </div>
  </main>
  <section style="max-width:900px;margin:0 56px;padding:16px 18px;border:1px solid #dadce0;border-radius:4px;color:#3c4043">
    <strong style="display:block;margin-bottom:6px;color:#202124">How to try the extension</strong>
    <ol style="margin:0;padding-left:20px">
      <li>Watch <b>$${price.toFixed(2)}</b> first: click the Watcher icon &rarr; <b>Watch price on this page</b> &rarr; click the price above.</li>
      <li>Click one of the price buttons above. The page reloads with the new price.</li>
      <li>Click the Watcher icon &rarr; <b>Check</b>. You should get a desktop notification (and an ntfy phone push if you set a topic).</li>
    </ol>
  </section>
</body>
</html>`;
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && u.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page());
    return;
  }
  if (req.method === 'POST' && u.pathname === '/set') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
    req.on('end', () => {
      const n = Number(new URLSearchParams(raw).get('price'));
      if (ALLOWED.includes(n)) price = n;
      res.writeHead(303, { Location: '/' });
      res.end();
    });
    return;
  }
  if (u.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('Not found');
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try:  PORT=8788 node demo/server.mjs  (PowerShell: $env:PORT=8788; node demo/server.mjs)`);
  } else {
    console.error(e);
  }
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Watcher — Price · local demo`);
  console.log(`  Open   http://127.0.0.1:${PORT}`);
  console.log(`  Try    watch the $${price.toFixed(2)} price, then change it on the page and press Check in the popup.`);
  console.log(`  Stop   Ctrl+C`);
});
