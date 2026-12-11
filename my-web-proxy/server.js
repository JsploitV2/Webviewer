const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const path = require('path');
const { URL } = require('url');

const app = express();
const PORT = process.env.PORT || 3000;

// Stores cookies set by target websites so the proxy can send them back later
const cookieJar = new Map();

function parseCookieHeader(headerStr = '') {
  const jar = {};
  for (const part of headerStr.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      jar[k] = v;
    }
  }
  return jar;
}

function buildUpstreamCookieHeader(incomingCookies, targetHost) {
  const pairs = [];
  for (const [k, v] of Object.entries(incomingCookies)) {
    const meta = cookieJar.get(k);
    if (meta && meta.domain === targetHost) {
      pairs.push(`${meta.name}=${v}`);
    }
  }
  return pairs.join('; ');
}

// Serve static assets and explicitly allow root scope for the Service Worker
app.use((req, res, next) => {
  if (req.path === '/sw.js') {
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// Proxy endpoint
app.get('/proxy', async (req, res) => {
  const targetUrl = req.query.url;

  if (!targetUrl) {
    return res.status(400).send('Missing ?url= parameter');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl.startsWith('http') ? targetUrl : `https://${targetUrl}`);
  } catch (err) {
    return res.status(400).send('Invalid URL provided.');
  }

  try {
    const incomingCookies = parseCookieHeader(req.headers.cookie || '');
    const upstreamCookieHeader = buildUpstreamCookieHeader(incomingCookies, parsedUrl.hostname);

    const requestHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Referer': `${parsedUrl.origin}/`
    };
    if (upstreamCookieHeader) {
      requestHeaders['Cookie'] = upstreamCookieHeader;
    }

    const response = await axios({
      method: req.method,
      url: parsedUrl.href,
      responseType: 'arraybuffer',
      headers: requestHeaders,
      validateStatus: () => true
    });

    const contentType = response.headers['content-type'] || 'text/html';

    // Strip frame-busting and restrictive CSP headers
    res.removeHeader('X-Frame-Options');
    res.removeHeader('Content-Security-Policy');
    res.removeHeader('Content-Security-Policy-Report-Only');
    res.setHeader('Content-Type', contentType);

    // Rewrite upstream Set-Cookie headers so they attach to your proxy domain safely
    const setCookieHeaders = response.headers['set-cookie'];
    if (Array.isArray(setCookieHeaders) && setCookieHeaders.length > 0) {
      const rewrittenCookies = setCookieHeaders.map((rawCookie) => {
        const [nvPart, ...attrs] = rawCookie.split(';');
        const eqIdx = nvPart.indexOf('=');
        const origName = eqIdx > 0 ? nvPart.slice(0, eqIdx).trim() : nvPart.trim();
        const origVal = eqIdx > 0 ? nvPart.slice(eqIdx + 1).trim() : '';
        const proxyKey = `px_${Buffer.from(`${parsedUrl.hostname}:${origName}`).toString('base64url')}`;

        cookieJar.set(proxyKey, {
          name: origName,
          value: origVal,
          domain: parsedUrl.hostname,
          path: '/'
        });

        const safeAttrs = attrs
          .map((a) => a.trim())
          .filter((a) => !/^domain=/i.test(a) && !/^samesite=/i.test(a) && !/^secure$/i.test(a));
        safeAttrs.push('Path=/', 'SameSite=Lax');

        return `${proxyKey}=${origVal}; ${safeAttrs.join('; ')}`;
      });
      res.setHeader('Set-Cookie', rewrittenCookies);
    }

    if (contentType.includes('text/html')) {
      const html = response.data.toString('utf-8');
      const $ = cheerio.load(html);

      const rewriteAttr = (selector, attr) => {
        $(selector).each((_, el) => {
          const val = $(el).attr(attr);
          if (
            val &&
            !val.startsWith('data:') &&
            !val.startsWith('javascript:') &&
            !val.startsWith('#')
          ) {
            try {
              const absolute = new URL(val, parsedUrl.href).href;
              $(el).attr(attr, `/proxy?url=${encodeURIComponent(absolute)}`);
            } catch (_) {}
          }
        });
      };

      rewriteAttr('a[href]', 'href');
      rewriteAttr('link[href]', 'href');
      rewriteAttr('script[src]', 'src');
      rewriteAttr('img[src]', 'src');
      rewriteAttr('form[action]', 'action');

      const safeTargetJson = JSON.stringify(parsedUrl.href);
      const clientBootSnippet = `
        <script>
          window.__PROXY_TARGET__ = ${safeTargetJson};
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
          }
        </script>
        <script src="/shim.js"></script>
      `;

      if ($('head').length) {
        $('head').prepend(clientBootSnippet);
      } else {
        $.root().prepend(clientBootSnippet);
      }

      return res.status(response.status).send($.html());
    }

    return res.status(response.status).send(response.data);
  } catch (error) {
    res.status(502).send(`Proxy Error: ${error.message}`);
  }
});

app.listen(PORT, () => {
  console.log(`Proxy server running on http://localhost:${PORT}`);
});
