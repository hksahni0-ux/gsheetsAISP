// Bridges between the sidebar page and the Apps Script server (google.script.run).

/** Promise wrapper around google.script.run. */
export function makeCaller(scriptRun) {
  return (fn, ...args) =>
    new Promise((resolve, reject) => {
      const runner = scriptRun
        .withSuccessHandler(resolve)
        .withFailureHandler((e) => reject(e instanceof Error ? e : new Error(String(e?.message || e))));
      runner[fn](...args);
    });
}

const NULL_BODY = new Set([101, 204, 205, 304]);

/** A fetch() look-alike that runs the request on the server via proxyFetch. */
export function makeProxyFetch(call) {
  return async (url, init = {}) => {
    const { signal, method = 'GET', headers = {}, body } = init;
    // The server call can't be cancelled, but Stop and timeouts should return control immediately.
    const aborted = new Promise((_, reject) => {
      const fail = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException('The request was stopped.', 'AbortError'));
      if (signal?.aborted) fail();
      else signal?.addEventListener('abort', fail, { once: true });
    });
    const r = await (signal ? Promise.race([call('proxyFetch', String(url), { method, headers, body }), aborted]) : call('proxyFetch', String(url), { method, headers, body }));
    if (signal?.aborted) throw new DOMException('The request was stopped.', 'AbortError');
    return new Response(NULL_BODY.has(r.status) ? null : r.body, { status: r.status, headers: r.headers || {} });
  };
}

/**
 * chrome.storage.local-style area backed by the server's per-user properties.
 * `preload` holds values the server baked into the page, so startup reads need no round-trip.
 */
export function makeStorageArea(call, preload = null) {
  const cache = { ...(preload || {}) };
  return {
    async get(keys) {
      const list = [keys].flat();
      const missing = list.filter((k) => !(k in cache));
      if (missing.length) Object.assign(cache, await call('storageGet', missing));
      return Object.fromEntries(list.filter((k) => k in cache).map((k) => [k, structuredClone(cache[k])]));
    },
    async set(obj) {
      Object.assign(cache, structuredClone(obj));
      return call('storageSet', obj);
    },
  };
}
