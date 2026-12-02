/*
 * sw.js  -  CaliLog service worker (registered by js/app.js only when the page is served over http or https).
 *
 * One published version of the app is one complete, checked set of files. This worker never mixes two versions.
 *
 * BUILD below is filled in by tools/publish.js when the site is built: an id for the version and, for every file of
 * the app, the SHA-256 of its exact bytes. In the project folder BUILD is empty and the worker does nothing at all
 * (the local preview reads the files straight from disk).
 *
 *  - install:   downloads every file of BUILD into this version's own cache ('calilog-<id>') and checks each one
 *               against its SHA-256. If a file is missing or different (the server may be half-way through an
 *               update) the whole install fails and is tried again later; the version in use is not touched.
 *               Files already stored and checked are not downloaded again.
 *  - waiting:   a new version does NOT take over while a page of the old one is open. js/app.js shows "A new version
 *               is ready" with a Reload button; pressing it sends { type: 'calilog-activate' } and the worker takes
 *               over. Without that, it takes over the next time the app is opened after being closed.
 *  - activate:  removes the caches of other versions (only names starting with 'calilog-'; other apps on the same
 *               origin are never touched) and takes control of open pages.
 *  - fetch:     every file of the app, the start page included, is answered from this version's cache and never
 *               from the network. A page therefore always runs files that belong together, starts without waiting
 *               for the network, and works offline. The start page is the scope folder itself or index.html in it
 *               (the routes live in the #fragment; a query string is ignored).
 *               If the cache is missing or not complete (cleared by the browser or by another app on this origin)
 *               the worker answers from the network instead and rebuilds the cache in the background.
 *  - Google Fonts (fonts.googleapis.com CSS, fonts.gstatic.com files): kept in a cache of their own, which survives
 *               updates.
 *  - anything else (api.github.com, other sites, files under the scope that are not part of the app): not touched.
 */
(function () {
  'use strict';
  const BUILD = /*BUILD*/{ id: null, files: {} }/*BUILD*/;

  const PREFIX = 'calilog-';
  const CACHE = BUILD.id ? PREFIX + BUILD.id : null;      // null: not a published build, nothing is cached
  const FONT_CACHE = PREFIX + 'fonts';
  const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
  const scope = self.registration ? self.registration.scope : self.location.href;
  const SCOPE_PATH = new URL(scope).pathname;             // '/calilog/' on the published site
  const urlOf = (path) => new URL(path, scope).href;
  const DONE_URL = urlOf('__calilog-complete__');         // a marker entry: this cache holds every file of BUILD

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

  /* Fills this version's cache. Resolves when every file is stored and checked; rejects otherwise. One at a time. */
  let building = null;
  let whole = null;                                       // Promise<boolean>: is the cache complete?
  function build() {
    if (!building) {
      building = caches.open(CACHE)
        .then((cache) => Promise.all(Object.keys(BUILD.files).map((path) => store(cache, path)))
          .then(() => cache.put(DONE_URL, new Response(BUILD.id, { headers: { 'Content-Type': 'text/plain' } }))))
        .then(() => { building = null; whole = Promise.resolve(true); },
          (e) => { building = null; throw e; });
    }
    return building;
  }
  function isWhole() {
    if (!whole) whole = caches.open(CACHE).then((cache) => cache.match(DONE_URL)).then((hit) => !!hit).catch(() => false);
    return whole;
  }
  function rebuild(ev) {
    whole = null;
    ev.waitUntil(build().catch(() => null));               // a failure here is tried again on a later request
  }

  function offlinePage() {
    return new Response('<h1>CaliLog is offline</h1><p>Open it once while online so it can work offline.</p>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  /* The server's present copy of one app file. 'no-cache' makes the browser ask the server instead of using a copy
     it kept from an earlier visit: without it, an old start page could be combined with newer scripts. */
  function fromServer(path) {
    return fetch(urlOf(path), { cache: 'no-cache' });
  }

  /* One file of the app: from this version's cache; from the server only while the cache is being rebuilt. */
  function appFile(ev, path) {
    return isWhole().then((ok) => {
      if (!ok) { rebuild(ev); return fromServer(path); }
      return caches.open(CACHE).then((cache) => cache.match(urlOf(path))).then((hit) => {
        if (hit) return hit;
        rebuild(ev);                                       // the cache was cleared behind our back
        return fromServer(path);
      });
    }).catch((e) => {
      if (ev.request.mode === 'navigate') return offlinePage();
      throw e;
    });
  }

  /* ------------------------------------------------------------------ fonts */

  function font(ev) {
    const req = ev.request;
    return caches.open(FONT_CACHE).then((cache) => cache.match(req).then((hit) => {
      const fresh = fetch(req).then((res) => {
        // The stylesheet is asked for without CORS, so its answer cannot be inspected ("opaque"); the font files
        // can. Either way a later good answer replaces whatever is stored.
        if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()).catch(() => null);
        return res;
      });
      if (!hit) return fresh;
      ev.waitUntil(fresh.catch(() => null));
      return hit;
    }));
  }

  /* ------------------------------------------------------------------ events */

  self.addEventListener('install', (ev) => {
    // No skipWaiting for a published version: it waits until the pages of the old one are gone, or until one asks.
    if (CACHE) ev.waitUntil(build());
    else self.skipWaiting();                               // the local preview: replace whatever was there at once
  });

  self.addEventListener('activate', (ev) => {
    ev.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.indexOf(PREFIX) === 0 && k !== CACHE && k !== FONT_CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim())
    );
  });

  self.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'calilog-activate') self.skipWaiting();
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
    ev.respondWith(appFile(ev, path));
  });
})();
