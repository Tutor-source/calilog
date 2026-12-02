/*
 * sw.js  -  CaliLog service worker (registered by js/app.js only when the page is served over http or https).
 *
 * One published version of the app is one complete, checked set of files. This worker never mixes two versions.
 *
 * BUILD below is filled in by tools/publish.js when the site is built: an id for the version and, for every file of
 * the app, the SHA-256 of its exact bytes. In the project folder BUILD is empty and the worker does nothing at all
 * (the local preview reads the files straight from disk). The placeholder is written as JSON, and its two markers
 * must not appear anywhere else in this file; tools/publish.js refuses to build otherwise.
 *
 *  - install:   downloads every file of BUILD into this version's own cache ('calilog-<id>') and checks each one
 *               against its SHA-256; then looks again, by name, that everything is really stored. If a file is
 *               missing or different (the server may be half-way through an update) or the cache was removed in the
 *               meantime, the whole install fails and is tried again later; the version in use is not touched.
 *               Files already stored and checked are not downloaded again.
 *  - waiting:   a new version does NOT take over while a page of the old one is open. js/app.js shows "A new version
 *               is ready" with a Reload button; pressing it sends { type: 'calilog-activate' } and the worker takes
 *               over. Without that, it takes over the next time the app is opened after being closed.
 *               One exception: a device that still has the first published version (cache 'calilog-v2'). That
 *               worker mixed old and new files and its pages cannot ask for the switch, so this one replaces it at
 *               once.
 *  - activate:  takes control of open pages and tidies up (see tidy).
 *  - tidy:      removes the caches of other versions, only names starting with 'calilog-' (other apps on the same
 *               origin are never touched), and never while another version is being installed or is waiting: that
 *               version's cache must stay. Runs on activate and whenever the start page is opened.
 *  - fetch:     every file of the app, the start page included, is answered from this version's cache and never
 *               from the network. A page therefore always runs files that belong together, starts without waiting
 *               for the network, and works offline. The start page is the scope folder itself or index.html in it
 *               (the routes live in the #fragment; a query string is ignored).
 *               If the cache is missing or not complete (cleared by the browser or by another app on this origin)
 *               the worker answers from the server instead, never from a copy the browser kept, and rebuilds the
 *               cache in the background.
 *  - Google Fonts (fonts.googleapis.com CSS, fonts.gstatic.com files): kept in a cache of their own, which survives
 *               updates. When nothing is stored yet and the network does not answer within a few seconds, the page
 *               goes on without them.
 *  - messages:  { type: 'calilog-activate' } take over now; { type: 'calilog-version' } with a MessagePort answers
 *               { id } of this version.
 *  - anything else (api.github.com, other sites, files under the scope that are not part of the app): not touched.
 */
(function () {
  'use strict';
  const BUILD = /*BUILD*/{ "id": "537b06d576bd7d74", "files": { "css/browse.css": "b575e6010f6dd7ab0d6beb75ec7ecb9e4ba1aa062c0f6a79e22a089505113c88", "css/progress.css": "d1d57fefd1079bbc5b43dcef08cd50c1922f141dc4d6a6f565b974f7e0587c3a", "css/skills.css": "7bf4af30e89e9ccdfe952bf88b8530c66d7f5cb81414b30c62c94df62fecfeb1", "css/today.css": "936012adf528b13ed67ce52c169fa2767840b9e8e20b0e07296f2848fa446b32", "icon.svg": "7484d38c0ee2420c533ddc0004d72d71d9228d68e186ef28860b6c2a30d0fb6b", "icons/apple-touch-icon.png": "fe907b020580ecf35d673630b1dd0c975a9baded7ecd9d7c8d091ca52e388ddf", "icons/icon-192.png": "d6bf33fce4e06801dc16a45ae8fef38d50ad3a24edb5828f59b98cf4ef00b652", "icons/icon-512.png": "6fd1a929409957809bea5519db3dab61c368afc9509f264c5fae0cad1dec4d0e", "index.html": "c94ca1292643fa061a7e9ec05eb8b211a2f42ff3d22ef0559c2380efff058b54", "js/app.js": "829aa643452e2613fb2c4581614c77d474d741f4a908d365ed9bc805a7276a8d", "js/boot.js": "f2ebf3c5ff71daabc0c2c3d43c29653aa49a7258138646a986df63d7ed799fb9", "js/charts.js": "040dd27bd8bd518ddc31bf2fc5142ec481e268ece2c57390df1866ca40dc74b9", "js/figure-core.js": "2de992a23d3eaa22ad83a7b0a546927bee425894fc960151ed7958244fff6991", "js/figure.js": "fc6cb011e09a758d1fc56ac1f09e0c85e6cb84cb75895e5d09e3ec2f9b1c476a", "js/library.js": "85e73974c90da5ccfbae8d847e13e3eb163e56ccdd3b252864d6c748747273bf", "js/logic.js": "3915d64fddd9cc638b0e38952de2cd7c9e6db6763fa9e85334f5720817543396", "js/poses/drills.js": "10bb2deb5070ec0201568d0d5f49acdef1f7b3cb4debc6883189a77f60ba31dd", "js/poses/legs-core.js": "9517674b68737bd51d9aa3ea34527efa9e398d64e34c49dc675977b895d1947b", "js/poses/levers.js": "a6f260c9e65661fea866b4ebb6781c4b371d9057a4cbb8ca7d5a417bd910e030", "js/poses/planche-lsit.js": "ee7b4c50b70b59f12a776a1f91cc69d78c3c24955cfb338c068424dca98e923e", "js/poses/press.js": "64c775358932186c7b450dd6c20e149e586b6500ab7350bbe2928fdf20ce9b8f", "js/poses/pull.js": "53b211ff8943524b234281b07cdf3659b2994fc39ef1ea94252fa986b1bfb4b7", "js/poses/reference.js": "a8f6e9a5401093b7abeb0ce0ba3b647ff26bae630c3e64c8797e1cc705a2659b", "js/screens/browse.js": "17b33b65bb07b2a69dda42fec8b5eb29e5e60ecf47bb865fb8429e3c0d152003", "js/screens/progress.js": "92ea96bba42a9376900ddaf8218b8a69189c901261b6b0805104e8b8a03572f3", "js/screens/skills.js": "6be327ea6c9f1f4a741be84d9e235d6b35277d0d71e4f175c59b00dcad038172", "js/screens/today.js": "2cf4945692c729aedc553237bf914cec21ac2e9cea57fd7a415126f5a4fb98b5", "js/store.js": "263df613746da80f98998c9ebeca24344c9f17d057c0d831a0a9d803a6988c9b", "manifest.json": "af33589d0182187393e16c3777d7b5c432f5e8667882a827cba59c668be3ca22", "styles.css": "50fcf2139d33a5e663095d8c8d01abdef0c622630f8bcd1beda95f15946650c4" } }/*BUILD*/;

  const PREFIX = 'calilog-';
  const CACHE = BUILD.id ? PREFIX + BUILD.id : null;      // null: not a published build, nothing is cached
  const FONT_CACHE = PREFIX + 'fonts';
  const LEGACY_CACHE = PREFIX + 'v2';                     // the one cache of the first published version
  const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
  const FONT_LIMIT = 40;                                  // most font answers kept
  const scope = self.registration ? self.registration.scope : self.location.href;
  const SCOPE_PATH = new URL(scope).pathname;             // '/calilog/' on the published site
  const urlOf = (path) => new URL(path, scope).href;
  const DONE_URL = urlOf('__calilog-complete__');         // a marker entry: this cache holds every file of BUILD
  const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

  function sha256(buffer) {
    return crypto.subtle.digest('SHA-256', buffer).then((digest) =>
      Array.from(new Uint8Array(digest)).map((b) => (b < 16 ? '0' : '') + b.toString(16)).join(''));
  }

  /* ------------------------------------------------------------------ this version's cache */

  /* Downloads and checks one file, unless it is already stored. */
  function store(cache, path) {
    const url = urlOf(path);
    return cache.match(url).then((hit) => {
      if (hit) return null;
      return fetch(new Request(url, { cache: 'no-cache' })).then((res) => {
        if (!res.ok) throw new Error(path + ' answered ' + res.status);
        const type = res.headers.get('Content-Type');
        return res.arrayBuffer().then((bytes) => sha256(bytes).then((hash) => {
          if (hash !== BUILD.files[path]) throw new Error(path + ' is not the file this version expects');
          return cache.put(url, new Response(bytes, { status: 200, headers: type ? { 'Content-Type': type } : {} }));
        }));
      });
    });
  }

  /* Rejects unless this version's cache, opened afresh by name, holds the marker and every file. A cache that was
     removed while it was being filled is caught here: what was written went nowhere. */
  function stored() {
    return caches.open(CACHE).then((cache) => cache.keys()).then((requests) => {
      const have = {};
      requests.forEach((r) => { have[r.url] = true; });
      const missing = Object.keys(BUILD.files).map(urlOf).concat(DONE_URL).filter((u) => !have[u]);
      if (missing.length) throw new Error('the stored copy is not complete (' + missing.length + ' missing)');
    });
  }

  /* Fills this version's cache. Resolves when every file is stored and checked; rejects otherwise. One at a time. */
  let building = null;
  function build() {
    if (!building) {
      building = caches.open(CACHE)
        .then((cache) => Promise.all(Object.keys(BUILD.files).map((path) => store(cache, path)))
          .then(() => cache.put(DONE_URL, new Response(BUILD.id, { headers: { 'Content-Type': 'text/plain' } }))))
        .then(stored)
        .then(() => { building = null; }, (e) => { building = null; throw e; });
    }
    return building;
  }

  /* A plain page for when the app itself cannot be shown. It tries again by itself, and has a link to try at once. */
  function plainPage(title, text) {
    return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<meta http-equiv="refresh" content="12"><title>' + title + '</title>' +
      '<body style="font-family:system-ui,sans-serif;background:#06070d;color:#e8eaf6;padding:32px 24px;line-height:1.5">' +
      '<h1 style="font-size:22px">' + title + '</h1><p>' + text + '</p><p><a href="" style="color:#c8ff47">Try again</a></p>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  function offlinePage() {
    return plainPage('CaliLog is offline', 'There is no connection, and the app is not stored on this device at the moment. It opens by itself when the connection is back.');
  }
  function slowPage() {
    return plainPage('CaliLog is still loading', 'The connection is very slow. This page tries again by itself every few seconds.');
  }

  /* The server's present copy of one app file. 'no-cache' makes the browser ask the server instead of using a copy
     it kept from an earlier visit: without it, an old start page could be combined with newer scripts. A page that
     is being opened does not wait for ever. */
  function fromServer(ev, path) {
    const answer = fetch(urlOf(path), { cache: 'no-cache' });
    return ev.request.mode === 'navigate' ? Promise.race([answer, later(8000).then(slowPage)]) : answer;
  }

  /* One file of the app: from this version's cache when the cache is complete; otherwise from the server while the
     cache is rebuilt in the background. */
  function appFile(ev, path) {
    return caches.open(CACHE)
      .then((cache) => Promise.all([cache.match(DONE_URL), cache.match(urlOf(path))]))
      .then((found) => {
        if (found[0] && found[1]) return found[1];
        ev.waitUntil(build().catch(() => null));           // a failure here is tried again on a later request
        return fromServer(ev, path);
      })
      .catch((e) => {
        if (ev.request.mode === 'navigate') return offlinePage();
        throw e;
      });
  }

  /* ------------------------------------------------------------------ tidying up */

  /* Is another version being installed, or waiting? Then its cache exists and must not be touched. */
  function busy() {
    const reg = self.registration;
    return !!(reg && (reg.installing || reg.waiting));
  }
  /* Copies the font answers out of the first published version's cache, so fonts keep working offline. */
  function keepFonts() {
    return Promise.all([caches.open(LEGACY_CACHE), caches.open(FONT_CACHE)]).then((c) => c[0].keys().then((requests) =>
      Promise.all(requests
        .filter((r) => { try { return FONT_HOSTS.indexOf(new URL(r.url).hostname) >= 0; } catch (e) { return false; } })
        .map((r) => c[0].match(r).then((res) => (res ? c[1].put(r, res) : null)))))).catch(() => null);
  }
  function tidy() {
    if (busy()) return Promise.resolve();
    return caches.keys().then((names) => {
      const old = names.filter((k) => k.indexOf(PREFIX) === 0 && k !== CACHE && k !== FONT_CACHE);
      if (!old.length) return null;
      return (old.indexOf(LEGACY_CACHE) >= 0 ? keepFonts() : Promise.resolve()).then(() => {
        if (busy()) return null;                           // looked again: something started in the meantime
        return Promise.all(old.map((k) => caches.delete(k)));
      });
    }).catch(() => null);
  }

  /* ------------------------------------------------------------------ fonts */

  function trim(cache) {
    return cache.keys().then((requests) => (requests.length > FONT_LIMIT
      ? Promise.all(requests.slice(0, requests.length - FONT_LIMIT).map((r) => cache.delete(r))) : null));
  }
  function font(ev) {
    const req = ev.request;
    return caches.open(FONT_CACHE).then((cache) => cache.match(req).then((hit) => {
      // The stylesheet is asked for without CORS, so its answer cannot be inspected ("opaque"); the font files can.
      // Either way a later good answer replaces whatever is stored.
      const fresh = fetch(req).then((res) => {
        if (!res || !(res.ok || res.type === 'opaque')) return res;
        const copy = res.clone();
        return cache.put(req, copy).then(() => trim(cache)).then(() => res, () => res);
      });
      // Keep the worker busy for a few seconds at most: a font host that answers late must not delay a new version
      // of the app from taking over.
      ev.waitUntil(Promise.race([fresh.catch(() => null), later(3000)]));
      if (hit) return hit;
      // Nothing stored yet: a network that never answers must not hold up the whole page.
      return Promise.race([fresh, later(4000).then(() => new Response('', { status: 504, statusText: 'Fonts not reachable' }))]);
    }));
  }

  /* ------------------------------------------------------------------ events */

  self.addEventListener('install', (ev) => {
    if (!CACHE) { self.skipWaiting(); return; }            // the local preview: replace whatever was there at once
    // No skipWaiting for a published version (it waits until the pages of the old one are gone, or until one asks),
    // except when the first published version is still on this device.
    ev.waitUntil(build().then(() => caches.has(LEGACY_CACHE)).then((legacy) => (legacy ? self.skipWaiting() : null)));
  });

  self.addEventListener('activate', (ev) => {
    ev.waitUntil(tidy().then(() => self.clients.claim()));
  });

  self.addEventListener('message', (ev) => {
    const type = ev.data && ev.data.type;
    if (type === 'calilog-activate') self.skipWaiting();
    else if (type === 'calilog-version' && ev.ports && ev.ports[0]) ev.ports[0].postMessage({ id: BUILD.id });
  });

  self.addEventListener('fetch', (ev) => {
    const req = ev.request;
    if (req.method !== 'GET') return;
    let url;
    try { url = new URL(req.url); } catch (e) { return; }
    if (FONT_HOSTS.indexOf(url.hostname) >= 0) { ev.respondWith(font(ev)); return; }
    if (!CACHE || url.origin !== self.location.origin || url.pathname.indexOf(SCOPE_PATH) !== 0) return;
    let path;
    try { path = decodeURIComponent(url.pathname.slice(SCOPE_PATH.length)); } catch (e) { return; }
    if (path === '') path = 'index.html';                  // the folder address is the start page
    if (!Object.prototype.hasOwnProperty.call(BUILD.files, path)) return;   // not a file of the app
    if (req.mode === 'navigate' && path === 'index.html') ev.waitUntil(tidy());   // a quiet moment to tidy up
    ev.respondWith(appFile(ev, path));
  });
})();
