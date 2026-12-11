(function () {
  const initialTarget = window.__PROXY_TARGET__ || window.location.href;
  let currentTarget = initialTarget;

  function notifyServiceWorker(targetUrl) {
    currentTarget = targetUrl;
    window.__PROXY_TARGET__ = targetUrl;
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'PROXY_SET_TARGET',
        targetUrl
      });
    }
  }

  function resolveVirtualUrl(inputUrl) {
    if (!inputUrl) return currentTarget;
    try {
      return new URL(String(inputUrl), currentTarget).href;
    } catch (_) {
      return currentTarget;
    }
  }

  function toSafeStateUrl(resolvedTarget) {
    const currentProxyUrl = new URL(window.location.href);
    currentProxyUrl.hash = `proxy_route=${encodeURIComponent(resolvedTarget)}`;
    return currentProxyUrl.pathname + currentProxyUrl.search + currentProxyUrl.hash;
  }

  function restoreFromHash() {
    const hash = window.location.hash || '';
    const match = hash.match(/proxy_route=([^&]+)/);
    if (match && match[1]) {
      try {
        notifyServiceWorker(decodeURIComponent(match[1]));
      } catch (_) {}
    }
  }

  const origPushState = history.pushState.bind(history);
  const origReplaceState = history.replaceState.bind(history);

  history.pushState = function (state, unused, url) {
    const resolved = resolveVirtualUrl(url);
    notifyServiceWorker(resolved);
    const nextState = Object.assign({}, state, { __proxiedTarget: resolved });
    return origPushState(nextState, unused, url != null ? toSafeStateUrl(resolved) : undefined);
  };

  history.replaceState = function (state, unused, url) {
    const resolved = resolveVirtualUrl(url);
    notifyServiceWorker(resolved);
    const nextState = Object.assign({}, state, { __proxiedTarget: resolved });
    return origReplaceState(nextState, unused, url != null ? toSafeStateUrl(resolved) : undefined);
  };

  window.addEventListener('popstate', (event) => {
    if (event.state && event.state.__proxiedTarget) {
      notifyServiceWorker(event.state.__proxiedTarget);
    } else {
      restoreFromHash();
    }
  });

  window.addEventListener('hashchange', restoreFromHash);

  if (navigator.serviceWorker) {
    navigator.serviceWorker.ready.then(() => notifyServiceWorker(currentTarget)).catch(() => {});
  }
  restoreFromHash();
})();
