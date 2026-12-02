/*
 * sw.js  -  CaliLog service worker (registered by js/app.js only when the page is served over http or https).
 * Cache: 'calilog-v2'. Bump the version when the file list changes; activate deletes older 'calilog-' caches only
 * (other apps may share this origin, so their caches are never touched).
 *  - install:   precaches the app shell (SHELL below: every file index.html loads, plus the manifest and icons),
 *               one file at a time so a missing file (a script not written yet) never aborts the install; skipWaiting.
 *  - activate:  deletes old calilog- caches; clients.claim.
 *  - the start page (the scope folder itself, or index.html in it): network first, falling back to the cached
 *               index.html (works offline; the routes live in the #fragment, so every deep link is this page).
 *               ONLY an answer to a start-page request that is the app's own page is ever stored as the offline
 *               index.html: opening any other file under the scope, or getting an error or sign-in page back,
 *               must not replace it.
 *  - every other same-origin GET (scripts, styles, icons, data, and other files opened directly):
 *               stale-while-revalidate, each under its own address.
 *  - Google Fonts (fonts.googleapis.com CSS, fonts.gstatic.com files): cache first, cached at run time.
 *  - api.github.com and every other cross-origin request: not intercepted.
 * Keep SHELL in step with the <link> and <script> tags in index.html (tools/publish.js refuses to publish when
 * they disagree).
 */
(function () {
  'use strict';
  const CACHE = 'calilog-v2';
  const SHELL = [
    './', 'index.html', 'styles.css',
    'css/today.css', 'css/skills.css', 'css/browse.css', 'css/progress.css',
    'js/library.js', 'js/figure-core.js', 'js/figure.js',
    'js/poses/reference.js', 'js/poses/press.js', 'js/poses/planche-lsit.js', 'js/poses/pull.js',
    'js/poses/levers.js', 'js/poses/legs-core.js', 'js/poses/drills.js',
    'js/store.js', 'js/logic.js', 'js/app.js', 'js/charts.js',
    'js/screens/today.js', 'js/screens/skills.js', 'js/screens/browse.js', 'js/screens/progress.js',
    'js/boot.js',
    'manifest.json', 'icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'
  ];
  const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
  const scope = self.registration ? self.registration.scope : self.location.href;
  const INDEX = new URL('index.html', scope).href;
  const SCOPE_PATH = new URL(scope).pathname;                       // '/calilog/' on the published site, '/' locally

  function isStartPage(url) {
    return url.origin === self.location.origin && (url.pathname === SCOPE_PATH || url.pathname === SCOPE_PATH + 'index.html');
  }
  function isHtml(res) { return /^text\/html\b/i.test(res.headers.get('Content-Type') || ''); }

  self.addEventListener('install', ev => {
    ev.waitUntil(
      caches.open(CACHE)
        .then(cache => Promise.all(SHELL.map(u => cache.add(new Request(new URL(u, scope).href, { cache: 'reload' })).catch(() => null))))
        .then(() => self.skipWaiting())
    );
  });

  self.addEventListener('activate', ev => {
    ev.waitUntil(
      caches.keys()
        .then(keys => Promise.all(keys.filter(k => k.indexOf('calilog-') === 0 && k !== CACHE).map(k => caches.delete(k))))
        .then(() => self.clients.claim())
    );
  });

  /* Stores a start-page answer as the offline index.html, but only when it really is the app's page (it carries the
     app's root element). An error page or a network's sign-in page answered with status 200 is never stored. */
  const APP_MARK = 'id="app"';
  function storeStartPage(res) {
    const look = res.clone(), keep = res.clone();
    return look.text()
      .then(body => (body.indexOf(APP_MARK) >= 0 ? caches.open(CACHE).then(c => c.put(INDEX, keep)) : null))
      .catch(() => null);
  }

  /* Only called for the start page (see isStartPage). */
  function networkFirstPage(ev) {
    const req = ev.request;
    return fetch(req).then(res => {
      if (res && res.ok && isHtml(res)) ev.waitUntil(storeStartPage(res));
      return res;
    }).catch(() => caches.open(CACHE).then(c => c.match(INDEX, { ignoreSearch: true }))
      .then(hit => hit || new Response('<h1>CaliLog is offline</h1><p>Open it once while online so it can work offline.</p>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
  }

  function staleWhileRevalidate(ev) {
    const req = ev.request;
    return caches.open(CACHE).then(cache => cache.match(req).then(hit => {
      const fresh = fetch(req).then(res => {
        if (res && res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => null);
        return res;
      });
      if (hit) {
        ev.waitUntil(fresh.catch(() => null));
        return hit;
      }
      return fresh;
    }));
  }

  function cacheFirst(req) {
    return caches.open(CACHE).then(cache => cache.match(req).then(hit => hit || fetch(req).then(res => {
      if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => null);
      return res;
    })));
  }

  self.addEventListener('fetch', ev => {
    const req = ev.request;
    if (req.method !== 'GET') return;
    let url;
    try { url = new URL(req.url); } catch (e) { return; }
    if (url.hostname === 'api.github.com') return;
    if (req.mode === 'navigate' && isStartPage(url)) { ev.respondWith(networkFirstPage(ev)); return; }
    if (FONT_HOSTS.indexOf(url.hostname) >= 0) { ev.respondWith(cacheFirst(req)); return; }
    if (url.origin === self.location.origin) { ev.respondWith(staleWhileRevalidate(ev)); return; }
  });
})();
