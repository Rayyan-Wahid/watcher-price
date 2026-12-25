/* Tiny raw-CDP client over the browser websocket (Node's built-in WebSocket).
   Used by the live demo scripts to drive a separately launched Chrome window and leave it running. */
export async function connectBrowser(port = 9333) {
  let ver = null, lastErr = null;
  for (let i = 0; i < 40 && !ver; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      ver = await r.json();
    } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 250)); }
  }
  if (!ver) throw new Error('Chrome CDP endpoint not reachable on port ' + port + ': ' + (lastErr && lastErr.message));
  const c = await connectBrowserWs(ver.webSocketDebuggerUrl);
  c.version = ver;
  return c;
}

export async function connectBrowserWs(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket failed to connect')), { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message} ${msg.error.data || ''} (${p.method})`));
      else p.resolve(msg.result);
    } else if (msg.method) {
      for (const l of listeners) { try { l(msg); } catch (e) { /* listener error */ } }
    }
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject, method });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  return { send, on: (fn) => listeners.add(fn), off: (fn) => listeners.delete(fn), close: () => ws.close() };
}

export async function attach(cdp, targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => cdp.send(method, params, sessionId);
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('eval failed: ' + ((d.exception && d.exception.description) || d.text) + '  ::  ' + String(expression).slice(0, 140));
    }
    return r.result.value;
  };
  return { sessionId, send, evaluate };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 20000, interval = 200, label = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label} (last: ${last && last.message ? last.message : JSON.stringify(last)})`);
}
