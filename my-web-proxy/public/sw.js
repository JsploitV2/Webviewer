self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const reqUrl = new URL(req.url);

  // Ignore requests to our own proxy UI, service worker, or already-proxied URLs
  if (reqUrl.origin === self.location.origin) {
    if (
      reqUrl.pathname === '/' ||
      reqUrl.pathname === '/index.html' ||
      reqUrl.pathname === '/sw.js' ||
      reqUrl.pathname.startsWith('/proxy')
    ) {
      return;
    }
  }

  // Determine the upstream target URL from the referring proxied page
  let targetUrl = req.url;
  if (req.referrer) {
    try {
      const refUrl = new URL(req.referrer);
      const baseTarget = refUrl.searchParams.get('url');
      if (baseTarget) {
        targetUrl = new URL(req.url, baseTarget).href;
      }
    } catch (_) {}
  }

  const proxiedUrl = `/proxy?url=${encodeURIComponent(targetUrl)}`;

  // Forward non-GET requests (like POST) when possible, otherwise GET
  const init = {
    method: req.method,
    headers: req.headers,
    mode: 'cors',
    credentials: 'omit',
    redirect: 'follow'
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = req.clone().body;
  }

  event.respondWith(
    fetch(proxiedUrl, req.method === 'GET' || req.method === 'HEAD' ? { redirect: 'follow' } : init)
  );
});
