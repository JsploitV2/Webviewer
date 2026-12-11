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
      const proxied = `/proxy?url=${encodeURIComponent(absolute)}`; return `url(${quote}${proxied}${quote})`;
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
    .actions { display: flex; gap: 0.75rem; flex-wrap: wrap;
