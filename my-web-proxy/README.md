# Node.js Web Proxy

A lightweight, self-hosted Node.js web proxy built with Express, Axios, Cheerio, and a Service Worker interception layer.

## Features

- **Server-Side Fetching (`/proxy`):** Fetches external pages and assets through an Express backend and strips restrictive framing headers (`X-Frame-Options`, `Content-Security-Policy`).
- **HTML & CSS Rewriting:** Rewrites links, scripts, images, media sources (`<video>`, `<audio>`, `<source>`), and CSS `url(...)` paths so resources route through `/proxy?url=...`.
- **Service Worker Interception (`public/sw.js`):** Intercepts dynamic `fetch()` and XHR requests made by client-side JavaScript.
- **Client-Side Routing Shim (`public/shim.js`):** Wraps `history.pushState` and `history.replaceState` using hash-encoded virtual routes (`#proxy_route=...`) to keep navigation in sync without 404 errors on refresh.
- **Scoped Cookie & Referer Forwarding:** Forwards an upstream `Referer` header and stores upstream `Set-Cookie` values in an in-memory proxy cookie jar.
- **Timeout & Error Handling:** Applies a 10-second upstream timeout and renders a clean HTML error page on `400`, `502`, and `504` errors.

## Project Structure

```text
my-web-proxy/
├── .gitignore
├── README.md
├── package.json
├── server.js
└── public/
    ├── index.html
    ├── sw.js
    └── shim.js
