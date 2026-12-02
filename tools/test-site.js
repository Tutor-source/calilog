#!/usr/bin/env node
/*
 * tools/test-site.js  -  tests the site exactly as it will be published, and how devices move between versions.
 *
 * Run:  node tools/test-site.js      (needs Microsoft Edge or Google Chrome, like tools/browser.js)
 *
 * Builds the public site from the last commit the way tools/publish.js does, serves it from memory under /calilog/
 * with GitHub Pages' caching header, and drives a real browser through it in three visits:
 *
 *   A. the site as published
 *      1. the app starts under the sub-folder; the service worker controls it and has stored every file, checked
 *      2. the stored copy stays the app after: opening another file as a page, another html page, a page that does
 *         not exist, a foreign page answered at the start address, and a changed start page on the server
 *      3. with the server unreachable the app still starts and shows the Library
 *      4. developer pages, tools, tests, the README and settings are not part of the site
 *      5. tools/check-live.js agrees that the served site is exactly the files of the last commit, and nothing else
 *   B. updates  (two marked copies of the site, "A" and "B": every script says which copy it came from)
 *      6. a device on A keeps running pure A while the server is half-way to B, and after B is complete it still
 *         runs pure A until it is told to switch; then it runs pure B. Never a mix.
 *      7. the page offers "Reload" when the new version is ready; offline start, a cleared cache and a server that
 *         accepts connections but never answers are all survived
 *   C. the upgrade from the first published version (the one devices already have), to this one
 *
 * Uncommitted changes are NOT tested (the site is built from the last commit); a note is printed when there are any.
 * Prints one line per check and exits with code 1 when any failed. No dependencies.
 * Set DEBUG_SITE=1 to also print everything the browser runs reported.
 */
'use strict';
const cp = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const publish = require('./publish.js');

const ROOT = path.resolve(__dirname, '..');
const FIRST_PUBLISHED = 'c0dd75193f68d727553ca29071a5cf77dfa83562';     // the gh-pages commit of the first release
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'calilog-site-'));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('ok   ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail === undefined ? '' : '  -- ' + JSON.stringify(detail).slice(0, 600))); }
}
function git(args, encoding) {
  return cp.execFileSync('git', args, { cwd: ROOT, encoding: encoding === undefined ? 'utf8' : encoding, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}
/* Runs "node <args>" WITHOUT blocking this process: the test's own web servers live here and must keep answering. */
function node(args, opts) {
  const limit = (opts && opts.timeout) || 120000;
  return new Promise((resolve) => {
    const child = cp.spawn(process.execPath, args, { cwd: ROOT, windowsHide: true });
    let stdout = '', stderr = '', done = false;
    const finish = (status) => { if (done) return; done = true; clearTimeout(timer); resolve({ status: status, stdout: stdout, stderr: stderr }); };
    const timer = setTimeout(() => { stderr += ' (stopped after ' + limit + ' ms)'; try { child.kill(); } catch (e) { /* already gone */ } finish(null); }, limit);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { stderr += String(e); finish(null); });
    child.on('close', (code) => finish(code));
  });
}
function listen(server) {
  return new Promise((resolve, reject) => { server.on('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
}

/* ---------------------------------------------------------------------------------------- the sites to serve */

/* A copy of a site in which every script, and the start page, says which copy it is. Finished like a real build. */
function marked(site, swTemplate, letter) {
  const files = new Map();
  for (const [name, bytes] of site.files) {
    if (name === 'sw.js') continue;
    if (name.endsWith('.js')) files.set(name, Buffer.concat([bytes, Buffer.from('\n;(window.__parts = window.__parts || []).push(' + JSON.stringify(letter + ':' + name) + ');\n')]));
    else if (name === 'index.html') files.set(name, Buffer.concat([bytes, Buffer.from('\n<!-- site ' + letter + ' -->\n')]));
    else files.set(name, bytes);
  }
  const stamped = publish.stampSite(files, swTemplate);
  files.set('sw.js', stamped.sw);
  return { id: stamped.id, files: files, scripts: [...files.keys()].filter((n) => n.endsWith('.js') && n !== 'sw.js').length };
}
function firstPublished() {
  try {
    const names = git(['ls-tree', '-r', '--name-only', FIRST_PUBLISHED]).split(/\r?\n/).filter(Boolean);
    const files = new Map();
    for (const n of names) if (n !== '.nojekyll') files.set(n, git(['show', FIRST_PUBLISHED + ':' + n], null));
    return { id: 'first', files: files };
  } catch (e) { return null; }
}

async function main() {
  const dirty = git(['status', '--porcelain']).trim();
  if (dirty) console.log('note: there are uncommitted changes; they are not part of this test (the site is built from the last commit).');
  let real;
  try { real = publish.buildSite('HEAD'); } catch (e) { check('the site builds from the last commit', false, String(e.message)); return; }
  const outDir = path.join(tmp, 'out');
  const built = await node(['tools/publish.js', '--out', outDir]);
  const sameAsOut = built.status === 0 && [...real.files].every(([n, b]) => fs.existsSync(path.join(outDir, n)) && Buffer.compare(fs.readFileSync(path.join(outDir, n)), b) === 0);
  check('the site builds from the last commit, the same way every time', sameAsOut && /^[0-9a-f]{16}$/.test(real.id), (built.stderr || built.stdout || '').trim().split('\n').slice(0, 4));
  if (built.status !== 0) return;
  const swTemplate = git(['show', 'HEAD:sw.js']);
  const appFiles = real.files.size - 1;                                   // every file but sw.js
  const sites = {
    real: real,
    // the real site plus a second html page that even carries the app's root element (for check 2 only)
    realPlus: { id: real.id, files: new Map([...real.files, ['other.html', Buffer.from('<!doctype html><title>Another page</title><div id="app"></div><p>This is not the start page.</p>')]]) },
    A: marked(real, swTemplate, 'A'),
    B: marked(real, swTemplate, 'B'),
    first: firstPublished(),
  };
  // the server half-way from A to B: B's sw.js and files, but one script is still A's
  sites.Bhalf = { id: sites.B.id, files: new Map(sites.B.files) };
  sites.Bhalf.files.set('js/logic.js', sites.A.files.get('js/logic.js'));

  // ---- serve like GitHub Pages: a sub-folder, a ten-minute caching header, an html page for unknown paths.
  // Switches: "offline" drops every connection, "portal" answers everything with a foreign page, "stall" accepts
  // connections and never answers, "stamp" adds a marker to the start page only (a changed file, no new version).
  const state = { site: 'realPlus', offline: false, portal: false, stall: false, stamp: false };
  const sockets = new Set();
  const siteServer = http.createServer((req, res) => {
    if (state.offline) { req.socket.destroy(); return; }
    if (state.stall) return;
    if (state.portal) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('<!doctype html><title>Sign in</title><h1>Sign in to use this network</h1>'); return; }
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400); res.end(); return; }
    const name = p === '/calilog/' ? 'index.html' : p.indexOf('/calilog/') === 0 ? p.slice('/calilog/'.length) : null;
    const files = sites[state.site].files;
    if (name === null || !files.has(name)) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<h1>404</h1>'); return; }
    let body = files.get(name);
    if (state.stamp && name === 'index.html') body = Buffer.concat([body, Buffer.from('\n<!-- changed-on-server -->\n')]);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(name).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    res.end(body);
  });
  siteServer.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const control = http.createServer((req, res) => {      // lets the page flip the switches; also a page on another origin
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/blank') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>elsewhere</title>'); return; }
    if (u.pathname === '/set') {
      for (const [k, v] of u.searchParams) {
        if (k === 'site' && sites[v]) state.site = v;
        else if (k in state && k !== 'site') state[k] = v === '1';
      }
    }
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(state));
  });
  const sitePort = await listen(siteServer), controlPort = await listen(control);
  const base = 'http://127.0.0.1:' + sitePort + '/calilog/';
  const ctl = 'http://127.0.0.1:' + controlPort;
  const reset = (site) => { state.site = site; state.offline = state.portal = state.stall = state.stamp = false; sockets.forEach((s) => { try { s.destroy(); } catch (e) { /* gone */ } }); };

  /* One visit: a list of [kind, value] steps run by tools/browser.js in ONE browser profile. Returns { results, tail }. */
  let stepNo = 0;
  async function visit(steps) {
    const args = [base, '--timeout', '170000'];
    for (const [kind, value] of steps) {
      if (kind === 'eval') { const f = path.join(tmp, 'step-' + (++stepNo) + '.js'); fs.writeFileSync(f, value); args.push('--eval', f); }
      else if (kind === 'goto') args.push('--goto', value);
      else if (kind === 'wait') args.push('--wait', String(value));
      else if (kind === 'click') args.push('--click', value);
      else if (kind === 'hash') args.push('--hash', value);
    }
    const run = await node(['tools/browser.js'].concat(args), { timeout: 200000 });
    if (process.env.DEBUG_SITE) console.log(String(run.stdout || '') + String(run.stderr || ''));
    const results = {}, order = [];
    for (const line of String(run.stdout || '').split(/\r?\n/)) {
      const m = /^\[eval\] (\{.*\})\s*$/.exec(line);
      if (!m) continue;
      try { const o = JSON.parse(m[1]); results[o.step] = o; order.push(o.step); } catch (e) { /* not one of ours */ }
    }
    const tail = String(run.stdout || '').split(/\r?\n/).filter((l) => /^\[(exception|console\.error)\]/.test(l)).slice(0, 4).concat(String(run.stderr || '').trim().split(/\r?\n/).slice(-3));
    return { results: results, order: order, tail: tail };
  }

  /* ---- page-side code (each string is the body of an async function run in the page) */
  const set = (label, query) => `return Object.assign({ step: '${label}' }, await (await fetch('${ctl}/set?${query}', { cache: 'no-store' })).json());`;
  /* What the page is running and what is stored: which copies the scripts and the start page came from. */
  const snapshot = (label) => `
    if (location.pathname === '/calilog/' || location.pathname === '/calilog/index.html') {
      try { await waitFor(() => typeof CaliApp === 'object' && document.querySelector('nav'), 8000); } catch (e) { /* reported below */ }
    }
    const reg = await navigator.serviceWorker.getRegistration();
    const parts = window.__parts || [];
    const names = (await caches.keys()).filter(n => n.indexOf('calilog-') === 0 && n !== 'calilog-fonts');
    let stored = 0, whole = false, storedIndex = '';
    for (const n of names) {
      const c = await caches.open(n);
      const keys = (await c.keys()).map(r => r.url);
      stored += keys.filter(u => u.indexOf('__calilog-complete__') < 0).length;
      whole = whole || keys.some(u => u.indexOf('__calilog-complete__') >= 0);
      const hit = await c.match('${base}index.html');
      if (hit) storedIndex = await hit.text();
    }
    const comments = (root) => Array.from(root.childNodes).filter(n => n.nodeType === 8).map(n => String(n.data).trim());
    const toast = document.querySelector('.toast');
    return { step: '${label}', here: location.pathname, app: typeof CaliApp === 'object' && !!document.querySelector('nav'), title: document.title,
      controlled: !!navigator.serviceWorker.controller, waiting: !!(reg && reg.waiting), installing: !!(reg && reg.installing),
      versions: Array.from(new Set(parts.map(p => p.split(':')[0]))).sort().join(''), scripts: parts.length,
      page: comments(document).filter(t => t.indexOf('site ') === 0).map(t => t.slice(5)).join(''),
      pageChanged: comments(document).indexOf('changed-on-server') >= 0,
      caches: names, stored: stored, whole: whole,
      storedIsApp: storedIndex.indexOf('<div id="app"') >= 0 && storedIndex.indexOf('<title>CaliLog</title>') >= 0, storedChanged: storedIndex.indexOf('changed-on-server') >= 0,
      toast: toast ? toast.innerText.replace(/\\s+/g, ' ').trim() : null };`;
  const ready = (label) => `
    await navigator.serviceWorker.ready;
    for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await sleep(100);
    for (let i = 0; i < 150; i++) {
      let whole = false;
      for (const n of await caches.keys()) if (n.indexOf('calilog-') === 0 && (await (await caches.open(n)).keys()).some(r => r.url.indexOf('__calilog-complete__') >= 0)) whole = true;
      if (whole) break;
      await sleep(100);
    }
    ${snapshot(label)}`;
  /* Asks the browser to look for a new version and waits until one is waiting (or until it clearly is not). */
  const update = (label, expectWaiting) => `
    const reg0 = await navigator.serviceWorker.getRegistration();
    let error = null;
    try { await reg0.update(); } catch (e) { error = String(e); }
    for (let i = 0; i < ${expectWaiting ? 150 : 40}; i++) {
      if (reg0.waiting) break;
      if (!${expectWaiting} && !reg0.installing && i > 15) break;
      await sleep(100);
    }
    const out = await (async () => { ${snapshot(label)} })();
    out.updateError = error;
    return out;`;

  try {
    /* ============================== A. the site as published ============================== */
    const a = await visit([
      ['eval', ready('start')],
      ['goto', base + 'js/store.js'], ['eval', snapshot('after-file')],
      ['goto', base + 'other.html'], ['eval', snapshot('after-other-page')],
      ['goto', base + 'no-such-page.html'], ['eval', snapshot('after-missing-page')],
      ['eval', set('portal-on', 'portal=1')],
      ['goto', base + '?via=portal-test'], ['eval', snapshot('during-portal')],
      ['eval', set('portal-off', 'portal=0')],
      ['eval', set('stamp-on', 'stamp=1')],
      ['goto', base + '?via=changed-file-test'], ['wait', 1500], ['eval', snapshot('changed-file')],
      ['eval', set('stamp-off', 'stamp=0')],
      ['eval', set('switch-off', 'offline=1')],
      ['goto', base], ['eval', `
        const s = await (async () => { ${snapshot('offline-start')} })();
        s.net = 'reachable';
        try { await fetch('${base}no-such-file.txt?probe=' + Date.now(), { cache: 'no-store' }); } catch (e) { s.net = 'unreachable'; }
        return s;`],
      ['hash', 'library'], ['eval', `
        try { await waitFor(() => /\\d+ exercises/.test(document.body.innerText), 8000); } catch (e) { /* reported below */ }
        const m = /(\\d+) exercises/.exec(document.body.innerText);
        const lib = typeof CaliLib === 'object' && CaliLib.EXERCISES ? (Array.isArray(CaliLib.EXERCISES) ? CaliLib.EXERCISES.length : Object.keys(CaliLib.EXERCISES).length) : null;
        return { step: 'offline-library', shown: m ? Number(m[1]) : null, inLibrary: lib, hash: location.hash };`],
      ['eval', set('switch-on', 'offline=0')],
      ['eval', `
        const out = {};
        for (const f of ['tools/contact-sheet.html', 'tools/ui-kit.html', 'tools/serve.js', 'tools/test-store.js', 'README.md', '.claude/launch.json', '.gitignore']) {
          out[f] = (await fetch('${base}' + f, { cache: 'no-store' })).status;
        }
        return { step: 'extras', status: out };`],
    ]);
    reset('real');
    let r = a.results;
    const s = r.start;
    check('1 the app starts under /calilog/ and the service worker controls it', !!s && s.app && s.controlled && s.title.indexOf('CaliLog') >= 0, s || a.tail);
    check('1 every file of this version is stored and checked, in a cache named after the version', !!s && s.whole && s.stored === appFiles && s.caches.join() === 'calilog-' + real.id, s && { caches: s.caches, stored: s.stored, expected: appFiles, whole: s.whole });
    const still = (key, where) => { const x = r[key]; return [!!x && x.storedIsApp && !x.storedChanged && x.whole && x.stored === appFiles && (!where || x.here === where), x || a.order]; };
    let c = still('after-file', '/calilog/js/store.js');
    check('2 opening another site file as a page leaves the stored app alone', c[0], c[1]);
    c = still('after-other-page', '/calilog/other.html');
    check('2 opening another html page leaves the stored app alone', c[0], c[1]);
    c = still('after-missing-page', '/calilog/no-such-page.html');
    check('2 a page that does not exist leaves the stored app alone', c[0], c[1]);
    c = still('during-portal', '/calilog/');
    check('2 when the network answers with a foreign page, the app still opens from its stored copy', c[0] && c[1].app === true && c[1].title.indexOf('CaliLog') >= 0, c[1]);
    c = still('changed-file', '/calilog/');
    check('2 a file changed on the server without a new version does not reach the app', c[0] && c[1].app === true && c[1].pageChanged === false, c[1]);
    const os1 = r['offline-start'], lib = r['offline-library'];
    check('3 the test really cut the connection', !!r['switch-off'] && r['switch-off'].offline === true && !!os1 && os1.net === 'unreachable', [r['switch-off'], os1 && os1.net]);
    check('3 with the server unreachable the app still starts', !!os1 && os1.app && os1.title.indexOf('CaliLog') >= 0, os1 || a.tail);
    check('3 offline, the Library opens and lists every exercise', !!lib && lib.shown !== null && lib.shown === lib.inLibrary && lib.hash === '#/library', lib || a.tail);
    const ex = r.extras;
    check('4 developer pages, tools, tests, README and settings are not on the site', !!ex && Object.values(ex.status).every((code) => code === 404), ex ? ex.status : a.tail);

    const live = await node(['tools/check-live.js', base, '--from-head']);
    check('5 check-live.js: the served site is exactly the files of the last commit', live.status === 0, String(live.stdout || '').trim().split(/\r?\n/).slice(-4));
    sites.leak = { id: real.id, files: new Map([...real.files, ['tools/ui-kit.html', Buffer.from('<!doctype html><title>leak</title>')]]) };
    state.site = 'leak';
    const leak = await node(['tools/check-live.js', base, '--from-head']);
    check('5 check-live.js notices a developer page that slipped onto the site', leak.status === 1 && /ON THE SITE\s+tools\/ui-kit\.html/.test(leak.stdout || ''), String(leak.stdout || '').trim().split(/\r?\n/).slice(-3));
    sites.drift = { id: real.id, files: new Map([...real.files, ['js/boot.js', Buffer.concat([real.files.get('js/boot.js'), Buffer.from('\n// changed after publishing\n')])]]) };
    state.site = 'drift';
    const drift = await node(['tools/check-live.js', base, '--from-head']);
    check('5 check-live.js notices a site file that differs, and that devices could not update to it', drift.status === 1 && /DIFFERENT\s+js\/boot\.js/.test(drift.stdout || '') && /WRONG VERSION\s+js\/boot\.js/.test(drift.stdout || ''), String(drift.stdout || '').trim().split(/\r?\n/).slice(-4));

    /* ============================== B. updates ============================== */
    reset('A');
    const b = await visit([
      ['eval', ready('first-visit')],
      ['goto', base], ['eval', snapshot('second-visit')],
      ['eval', set('server-half-way', 'site=Bhalf')],
      ['eval', update('half-way-update', false)],
      ['goto', base], ['eval', snapshot('during-half-way')],
      ['eval', set('server-on-B', 'site=B')],
      ['eval', update('update-found', true)],
      ['goto', base], ['wait', 600], ['eval', snapshot('before-switch')],
      ['click', '.toast-action'], ['wait', 3500], ['eval', snapshot('after-switch')],
      ['eval', set('b-offline', 'offline=1')],
      ['goto', base], ['eval', snapshot('B-offline')],
      ['eval', set('b-online', 'offline=0')],
      ['eval', `
        for (const n of await caches.keys()) await caches.delete(n);
        let left = 0;                                   // stored app files that survived (an empty cache may be re-made at once)
        for (const n of await caches.keys()) if (n !== 'calilog-fonts') left += (await (await caches.open(n)).keys()).length;
        return { step: 'cache-cleared', left: left, names: await caches.keys() };`],
      ['goto', base], ['eval', ready('after-clearing')],
      ['eval', set('b-offline-2', 'offline=1')],
      ['goto', base], ['eval', snapshot('rebuilt-offline')],
      ['eval', set('b-stall', 'offline=0&stall=1')],
      ['goto', base], ['eval', snapshot('server-silent')],
      ['eval', `return { step: 'done' };`],
    ]);
    reset('real');
    r = b.results;
    const pure = (x, letter) => !!x && x.app && x.versions === letter && x.scripts === sites.A.scripts && x.page === letter;
    check('6 first and second visit run one complete copy (A)', pure(r['first-visit'], 'A') && pure(r['second-visit'], 'A') && r['second-visit'].caches.join() === 'calilog-' + sites.A.id, [r['first-visit'], r['second-visit']].map((x) => x && { v: x.versions, n: x.scripts, page: x.page, caches: x.caches }));
    const half = r['half-way-update'], during = r['during-half-way'];
    check('6 a server half-way through an update is refused as a whole: nothing waits, the app stays pure A', !!half && half.waiting === false && pure(during, 'A') && during.caches.indexOf('calilog-' + sites.A.id) >= 0, [half && { waiting: half.waiting, installing: half.installing, err: half.updateError }, during && { v: during.versions, page: during.page, caches: during.caches }]);
    const found = r['update-found'], before = r['before-switch'], after = r['after-switch'];
    check('6 a complete new version is downloaded and then waits; the open app is told, and stays pure A', !!found && found.waiting === true && /new version/i.test(found.toast || '') && found.versions === 'A', found && { waiting: found.waiting, toast: found.toast, v: found.versions });
    check('6 opening the app again before switching still runs pure A, and offers Reload', pure(before, 'A') && before.waiting === true && /new version/i.test(before.toast || ''), before && { v: before.versions, page: before.page, waiting: before.waiting, toast: before.toast });
    check('6 after pressing Reload the app runs pure B and only B is stored', pure(after, 'B') && after.waiting === false && after.caches.join() === 'calilog-' + sites.B.id && after.whole && after.stored === appFiles, after && { v: after.versions, page: after.page, caches: after.caches, stored: after.stored, whole: after.whole });
    check('7 the new version starts offline', pure(r['B-offline'], 'B'), r['B-offline'] && { v: r['B-offline'].versions, app: r['B-offline'].app } || b.tail);
    const cleared = r['after-clearing'], rebuilt = r['rebuilt-offline'];
    check('7 after the stored files are cleared, the app loads from the network and stores a complete copy again', !!r['cache-cleared'] && r['cache-cleared'].left === 0 && pure(cleared, 'B') && cleared.whole && cleared.stored === appFiles, cleared && { v: cleared.versions, whole: cleared.whole, stored: cleared.stored } || b.order);
    check('7 and then starts offline again', pure(rebuilt, 'B'), rebuilt && { v: rebuilt.versions, app: rebuilt.app } || b.tail);
    check('7 a server that accepts connections but never answers does not stop the app from starting', pure(r['server-silent'], 'B') && !!r.done, r['server-silent'] && { v: r['server-silent'].versions, app: r['server-silent'].app } || b.tail);

    /* ============================== C. upgrade from the first published version ============================== */
    if (!sites.first) console.log('note: the first published version (' + FIRST_PUBLISHED.slice(0, 7) + ') is not in this repository; the upgrade test was skipped.');
    else {
      reset('first');
      const t = await visit([
        ['eval', `
          await navigator.serviceWorker.ready;
          for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await sleep(100);
          let n = 0;
          for (let i = 0; i < 100; i++) { n = (await caches.keys()).indexOf('calilog-v2') >= 0 ? (await (await caches.open('calilog-v2')).keys()).length : 0; if (n >= 31) break; await sleep(100); }
          return { step: 'old-installed', controlled: !!navigator.serviceWorker.controller, oldStored: n, app: typeof CaliApp === 'object' };`],
        ['eval', set('server-new', 'site=real')],
        ['goto', base + '?first-visit-after-release'], ['eval', update('first-load-after-release', true)],
        ['goto', ctl + '/blank'], ['wait', 2500],
        ['goto', base], ['eval', ready('reopened')],
        ['eval', set('t-offline', 'offline=1')],
        ['goto', base], ['eval', snapshot('reopened-offline')],
        ['eval', set('t-online', 'offline=0')],
      ]);
      reset('real');
      r = t.results;
      const old = r['old-installed'], firstLoad = r['first-load-after-release'], re = r.reopened;
      check('C a device on the first published version: installed as that version stored it', !!old && old.controlled && old.app && old.oldStored >= 31, old || t.tail);
      check('C its first start after this release works, and the new version is downloaded and waits', !!firstLoad && firstLoad.app === true && firstLoad.waiting === true, firstLoad && { app: firstLoad.app, waiting: firstLoad.waiting, caches: firstLoad.caches, err: firstLoad.updateError } || t.tail);
      check('C after closing and opening the app it runs this version, and the old stored files are gone', !!re && re.app && re.controlled && re.whole && re.stored === appFiles && re.caches.join() === 'calilog-' + real.id && re.waiting === false, re && { app: re.app, caches: re.caches, stored: re.stored, whole: re.whole, waiting: re.waiting } || t.tail);
      check('C and it starts offline', !!r['reopened-offline'] && r['reopened-offline'].app === true, r['reopened-offline'] || t.tail);
    }
  } finally {
    reset('real');
    siteServer.close(); control.close();
    if (typeof siteServer.closeAllConnections === 'function') { siteServer.closeAllConnections(); control.closeAllConnections(); }
  }
}

main().catch((e) => { failed++; console.log('FAIL the test itself broke  -- ' + (e && e.stack || e)); }).then(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* a leftover temp folder is harmless */ }
  console.log('\n' + (passed + failed) + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
