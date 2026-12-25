/* Watcher — Price · optional phone push via ntfy (https://ntfy.sh).
   Shared by the service worker (importScripts) and the popup (<script>).
   A setting is either empty (push off) or a canonical URL such as
   https://ntfy.sh/my-topic. The bare topic and ntfy.sh/topic are accepted too. */
(function (root) {
  'use strict';

  const DEFAULT_SERVER = 'https://ntfy.sh';
  const TOPIC_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const TIMEOUT_MS = 10000;

  /* Accepts "", "my-topic", "ntfy.sh/my-topic", "https://ntfy.sh/my-topic",
     or a self-hosted URL like "http://127.0.0.1:8080/my-topic". */
  function parseInput(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return { ok: true, empty: true, server: '', topic: '', url: '' };

    let server = DEFAULT_SERVER;
    let topic = s;
    const hasScheme = /^https?:\/\//i.test(s);
    const looksLikeUrl = hasScheme || /^[^/\s]+\.[^/\s]+(?::\d+)?\//.test(s) || /^(?:localhost|[^/\s]+:\d+)\//i.test(s);

    if (looksLikeUrl) {
      let u;
      try {
        u = new URL(hasScheme ? s : 'https://' + s);
      } catch (e) {
        return { ok: false, error: 'Enter a topic name, or a URL like https://ntfy.sh/your-topic' };
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return { ok: false, error: 'Push URL must start with http:// or https://' };
      }
      server = u.origin;
      const seg = u.pathname.split('/').filter(Boolean)[0] || '';
      try { topic = decodeURIComponent(seg); } catch (e) { topic = seg; }
    }

    if (!TOPIC_RE.test(topic)) {
      return { ok: false, error: 'Topic must be 1–64 characters: letters, numbers, "_" or "-"' };
    }
    return { ok: true, empty: false, server, topic, url: server + '/' + topic };
  }

  /* POST a JSON publish request to the ntfy server root. JSON keeps Unicode
     titles intact (HTTP headers are Latin-1) and lets us set click/tags. */
  async function send(ntfyUrl, msg, fetchImpl) {
    const p = parseInput(ntfyUrl);
    if (!p.ok) return { ok: false, error: p.error };
    if (p.empty) return { ok: false, error: 'No push topic configured' };

    const m = msg || {};
    const body = {
      topic: p.topic,
      title: String(m.title || 'Watcher — Price'),
      message: String(m.message || ''),
      priority: m.priority == null ? 3 : m.priority
    };
    if (m.click) body.click = String(m.click);
    if (Array.isArray(m.tags) && m.tags.length) body.tags = m.tags.map(String);

    const f = fetchImpl || root.fetch.bind(root);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : 0;
    try {
      const res = await f(p.server + '/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache': 'no' },
        body: JSON.stringify(body),
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (!res.ok) {
        let detail = '';
        try {
          const text = await res.text();
          try {
            const j = JSON.parse(text);
            detail = j && (j.error || j.message) ? String(j.error || j.message) : text;
          } catch (e) { detail = text; }
        } catch (e) { /* ignore */ }
        detail = detail.replace(/\s+/g, ' ').trim().slice(0, 160);
        return { ok: false, status: res.status, error: 'ntfy returned HTTP ' + res.status + (detail ? ': ' + detail : '') };
      }
      return { ok: true };
    } catch (e) {
      const aborted = e && e.name === 'AbortError';
      return { ok: false, error: aborted ? 'ntfy did not respond in time' : 'Network error: ' + ((e && e.message) || e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  root.WatcherNtfy = { parseInput, send, DEFAULT_SERVER, TIMEOUT_MS };
})(typeof globalThis !== 'undefined' ? globalThis : self);
