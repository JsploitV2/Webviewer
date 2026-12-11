const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const path = require('path');
const { URL } = require('url');

const app = express();
const PORT = process.env.PORT || 3000;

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
    const response = await axios({
      method: req.method,
      url: parsedUrl.href,
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      validateStatus: () => true
    });

    const contentType = response.headers['content-type'] || 'text/html';

    // Strip frame-busting and restrictive CSP headers
    res.removeHeader('X-Frame-Options');
    res.removeHeader('Content-Security-Policy');
    res.removeHeader('Content-Security-Policy-Report-Only');
    res.setHeader('Content-Type', contentType);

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
