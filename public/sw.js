const clientTargets = new Map();

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'PROXY_SET_TARGET' || !data.targetUrl) return;

  const clientId = event.source && event.source.id;
  if (clientId) {
    clientTargets.set(clientId, data.targetUrl);
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const reqUrl = new URL(req.url);

  // Let direct requests to our own UI, service worker, shim, or /proxy pass through
  if (reqUrl.origin === self.location.origin) {
    if (
      reqUrl.pathname === '/' ||
      reqUrl.pathname === '/index.html' ||
      reqUrl.pathname === '/sw.js' ||
      reqUrl.pathname === '/shim.js' ||
      reqUrl.pathname.startsWith('/proxy')
    ) {
      return;
    }
  }

  let baseTarget = null;
  if (event.clientId && clientTargets.has(event.clientId)) {
    baseTarget = clientTargets.get(event.clientId);
  } else if (req.referrer) {
    try {
      const refUrl = new URL(req.referrer);
      const hashMatch = (refUrl.hash || '').match(/proxy_route=([^&]+)/);
      if (hashMatch && hashMatch[1]) {
        baseTarget = decodeURIComponent(hashMatch[1]);
      } else {
        baseTarget = refUrl.searchParams.get('url');
      }
    } catch (_) {}
  }

  const targetUrl = baseTarget ? new URL(req.url, baseTarget).href : req.url;
  const proxiedUrl = `/proxy?url=${encodeURIComponent(targetUrl)}`;

  const init = {
    method: req.method,
    headers: req.headers,
    mode: 'same-origin',
    credentials: 'same-origin',
    redirect: 'follow'
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = req.clone().body;
  }

  event.respondWith(
    fetch(
      proxiedUrl,
      req.method === 'GET' || req.method === 'HEAD'
        ? { credentials: 'same-origin', redirect: 'follow' }
        : init
    )
  );
});
