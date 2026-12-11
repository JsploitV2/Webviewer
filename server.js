const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const path = require('path');
const { URL } = require('url');

const app = express();
const PORT = process.env.PORT || 3000;
const UPSTREAM_TIMEOUT_MS = 10000;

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

function rewriteCssUrls(cssText, baseUrl) {
  return cssText.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (match, quote, rawAssetUrl) => {
    const trimmed = (rawAssetUrl || '').trim();
    if (
      !trimmed ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      trimmed.startsWith('#')
    ) {
      return match;
    }

    try {
      const absolute = new URL(trimmed, baseUrl).href;
      const proxied = `/proxy?url=${encodeURIComponent(absolute)}`;
      return `url(${quote}${proxied}${quote})`;
    } catch (_) {
      return match;
    }
  });
}

function renderErrorPage(res, statusCode, title, message, targetUrl) {
  const safeTitle = String(title || 'Proxy Error').replace(/[<>&"]/g, '');
  const safeMessage = String(message || 'Unable to load the requested page.').replace(/[<>&"]/g, '');
  const safeTarget = targetUrl ? String(targetUrl).replace(/[<>&"]/g, '') : '';

  res.status(statusCode).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0f172a;
      color: #f8fafc;
      padding: 1.5rem;
    }
    .card {
      width: 100%;
      max-width: 520px;
      padding: 2rem;
      background: #1e293b;
      border-radius: 12px;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.4);
    }
    .code {
      display: inline-block;
      font-size: 0.85rem;
      font-weight: 700;
      color: #93c5fd;
      background: rgba(59, 130, 246, 0.15);
      padding: 0.25rem 0.6rem;
      border-radius: 6px;
      margin-bottom: 0.75rem;
    }
    h1 { margin: 0 0 0.5rem; font-size: 1.4rem; }
    p { margin: 0 0 1rem; color: #cbd5e1; line-height: 1.5; }
    .url-box {
      font-size: 0.85rem;
      color: #94a3b8;
      background: #0f172a;
      padding: 0.6rem 0.75rem;
      border-radius: 8px;
      word-break: break-all;
      margin-bottom: 1.25rem;
    }
    .actions { display: flex; gap: 0.75rem; flex-wrap: wrap; }
    a, button {
      padding: 0.65rem 1.1rem;
      border-radius: 8px;
      border: none;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      font-size: 0.95rem;
    }
    .primary { background: #3b82f6; color: #ffffff; }
    .secondary { background: #334155; color: #f8fafc; }
  </style>
</head>
<body>
  <div class="card">
    <div class="code">HTTP ${statusCode}</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    ${safeTarget ? `<div class="url-box">${safeTarget}</div>` : ''}
    <div class="actions">
      <a class="primary" href="/">Back to Home</a>
      <button class="secondary" type="button" onclick="window.location.reload()">Try Again</button>
    </div>
  </div>
</body>
</html>`);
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
    return renderErrorPage(
      res,
      400,
      'Missing Target URL',
      'No ?url= parameter was provided in the request.'
    );
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl.startsWith('http') ? targetUrl : `https://${targetUrl}`);
  } catch (err) {
    return renderErrorPage(
      res,
      400,
      'Invalid URL',
      'The website address entered could not be parsed as a valid URL.',
      targetUrl
    );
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
      timeout: UPSTREAM_TIMEOUT_MS,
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
      rewriteAttr('source[src]', 'src');
      rewriteAttr('video[src]', 'src');
      rewriteAttr('video[poster]', 'poster');
      rewriteAttr('audio[src]', 'src');
      rewriteAttr('form[action]', 'action');

      // Rewrite CSS url(...) inside <style> tags
      $('style').each((_, el) => {
        const cssContent = $(el).html();
        if (cssContent) {
          $(el).html(rewriteCssUrls(cssContent, parsedUrl.href));
        }
      });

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

    // Rewrite CSS url(...) in standalone stylesheet responses
    if (contentType.includes('text/css')) {
      const cssText = response.data.toString('utf-8');
      return res.status(response.status).send(rewriteCssUrls(cssText, parsedUrl.href));
    }

    return res.status(response.status).send(response.data);
  } catch (error) {
    const isTimeout =
      error.code === 'ECONNABORTED' ||
      error.code === 'ETIMEDOUT' ||
      /timeout/i.test(error.message || '');

    const fallbackUrl = parsedUrl ? parsedUrl.href : targetUrl;

    if (isTimeout) {
      return renderErrorPage(
        res,
        504,
        'Request Timed Out',
        `The target server did not respond within ${UPSTREAM_TIMEOUT_MS / 1000} seconds.`,
        fallbackUrl
      );
    }

    return renderErrorPage(
      res,
      502,
      'Proxy Error',
      error.message || 'Could not connect to the target site.',
      fallbackUrl
    );
  }
});

app.listen(PORT, () => {
  console.log(`Proxy server running on http://localhost:${PORT}`);
});
