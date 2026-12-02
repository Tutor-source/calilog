#!/usr/bin/env node
/*
 * tools/test-site.js  -  tests the site exactly as it will be published, and how devices move between versions.
 *
 * Run:  node tools/test-site.js      (needs Microsoft Edge or Google Chrome, like tools/browser.js; about 5 minutes)
 *
 * Builds the public site from the last commit the way tools/publish.js does, serves it from memory under /calilog/
 * with GitHub Pages' caching header, and drives a real browser through it in seven separate visits (each visit is a
 * fresh browser profile, so a failure in one does not spoil the others):
 *
 *   1-5  the site as published: it starts under the sub-folder with every file stored and checked; the stored copy
 *        stays the app whatever else is opened or answered; it starts offline; nothing but the app is served;
 *        Settings shows the version and can ask for updates; tools/check-live.js agrees with all of it
 *   6    an update, with marked copies "A", "B", "C" in which every script says which copy it came from: a server
 *        half-way to B is refused as a whole; a complete B is downloaded and waits while the app stays pure A;
 *        the notice appears and comes back; Reload gives pure B; other apps' stored files and the fonts survive;
 *        the next update is applied from Settings
 *   7    two releases in quick succession: B takes over while C is still downloading, and C must still arrive whole;
 *        a download whose stored files vanish half-way does not count as finished
 *   8    trouble: offline start, leftovers, stored files cleared (online and offline), a server that never answers
 *        (with and without a stored copy), an older start page kept by the browser itself
 *   9    the upgrade from the first published version, which devices already have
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
  else { failed++; console.log('FAIL ' + name + (detail === undefined ? '' : '  -- ' + JSON.stringify(detail).slice(0, 700))); }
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
  const inside = publish.readBuild(real.files.get('sw.js'));
  check('the site builds from the last commit, the same way every time, and its sw.js lists exactly its files',
    sameAsOut && /^[0-9a-f]{16}$/.test(real.id) && !!inside && inside.id === real.id && Object.keys(inside.files).sort().join() === [...real.files.keys()].filter((n) => n !== 'sw.js').sort().join(),
    (built.stderr || built.stdout || '').trim().split('\n').slice(0, 4));
  if (built.status !== 0) return;
  const swTemplate = git(['show', 'HEAD:sw.js']);
  const appFiles = real.files.size - 1;                                   // every file but sw.js
  const sites = {
    real: real,
    // the real site plus a second html page that even carries the app's root element (for check 2 only)
    realPlus: { id: real.id, files: new Map([...real.files, ['other.html', Buffer.from('<!doctype html><title>Another page</title><div id="app"></div><p>This is not the start page.</p>')]]) },
    A: marked(real, swTemplate, 'A'),
    B: marked(real, swTemplate, 'B'),
    C: marked(real, swTemplate, 'C'),
    first: firstPublished(),
  };
  // the server half-way from A to B: B's sw.js and files, but one script is still A's
  sites.Bhalf = { id: sites.B.id, files: new Map(sites.B.files) };
  sites.Bhalf.files.set('js/logic.js', sites.A.files.get('js/logic.js'));
  const scripts = sites.A.scripts;

  // ---- serve like GitHub Pages: a sub-folder, a ten-minute caching header, an html page for unknown paths.
  // Switches: "offline" drops every connection, "portal" answers everything with a foreign page, "stall" accepts
  // connections and never answers, "slow" answers every file but sw.js late, "stamp" adds a marker to the start page
  // only (a changed file without a new version), "nostore" tells the browser not to keep scripts in its own cache.
  const state = { site: 'realPlus', offline: false, portal: false, stall: false, slow: false, stamp: false, nostore: false };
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
    const send = () => { res.writeHead(200, { 'Content-Type': MIME[path.extname(name).toLowerCase()] || 'application/octet-stream', 'Cache-Control': state.nostore && name.endsWith('.js') ? 'no-store' : 'max-age=600' }); res.end(body); };
    if (state.slow && name !== 'sw.js') setTimeout(send, 1500); else send();
  });
  siteServer.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const control = http.createServer((req, res) => {      // lets the page flip the switches; also a page on another origin
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/blank') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>elsewhere</title>'); return; }
    if (u.pathname === '/set') {
      for (const [k, v] of u.searchParams) {
        if (k === 'site' && sites[v]) state.site = v;
        else if (k in state && k !== 'site') {
          const was = state[k];
          state[k] = v === '1';
          if (k === 'stall' && was && !state[k]) sockets.forEach((sock) => { try { sock.destroy(); } catch (e) { /* gone */ } });
        }
      }
    }
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(state));
  });
  const sitePort = await listen(siteServer), controlPort = await listen(control);
  const base = 'http://127.0.0.1:' + sitePort + '/calilog/';
  const ctl = 'http://127.0.0.1:' + controlPort;
  const reset = (site) => { state.site = site; state.offline = state.portal = state.stall = state.slow = state.stamp = state.nostore = false; sockets.forEach((s) => { try { s.destroy(); } catch (e) { /* gone */ } }); };
  let visits = 0;
  const fresh = () => base + '?visit=' + (++visits);      // the start page under an address the browser has not kept

  /* One visit: a list of [kind, value] steps run by tools/browser.js in ONE browser profile. Returns { results, tail }. */
  let stepNo = 0;
  async function visit(steps) {
    const args = [base, '--timeout', '230000'];
    for (const [kind, value] of steps) {
      if (kind === 'eval') { const f = path.join(tmp, 'step-' + (++stepNo) + '.js'); fs.writeFileSync(f, value); args.push('--eval', f); }
      else if (kind === 'goto') args.push('--goto', value);
      else if (kind === 'wait') args.push('--wait', String(value));
      else if (kind === 'hash') args.push('--hash', value);
    }
    const run = await node(['tools/browser.js'].concat(args), { timeout: 260000 });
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
      try { await waitFor(() => (typeof CaliApp === 'object' && document.querySelector('nav')) || /CaliLog is offline/.test(document.body.innerText), 8000); } catch (e) { /* reported below */ }
    }
    const reg = await navigator.serviceWorker.getRegistration();
    const parts = window.__parts || [];
    const all = await caches.keys();
    const names = all.filter(n => n.indexOf('calilog-') === 0 && n !== 'calilog-fonts');
    let stored = 0, whole = false, storedIndex = '';
    const complete = [];
    for (const n of names) {
      const c = await caches.open(n);
      const keys = (await c.keys()).map(r => r.url);
      stored += keys.filter(u => u.indexOf('__calilog-complete__') < 0).length;
      if (keys.some(u => u.indexOf('__calilog-complete__') >= 0)) { whole = true; complete.push(n); }
      const hit = await c.match('${base}index.html');
      if (hit) storedIndex = await hit.text();
    }
    const comments = (root) => Array.from(root.childNodes).filter(n => n.nodeType === 8).map(n => String(n.data).trim());
    const toast = document.querySelector('.toast');
    return { step: '${label}', here: location.pathname, app: typeof CaliApp === 'object' && !!document.querySelector('nav'), title: document.title,
      offlinePage: /CaliLog is offline/.test(document.body.innerText),
      controlled: !!navigator.serviceWorker.controller, waiting: !!(reg && reg.waiting), installing: !!(reg && reg.installing),
      versions: Array.from(new Set(parts.map(p => p.split(':')[0]))).sort().join(''), scripts: parts.length,
      page: comments(document).filter(t => t.indexOf('site ') === 0).map(t => t.slice(5)).join(''),
      pageChanged: comments(document).indexOf('changed-on-server') >= 0,
      caches: names, stored: stored, whole: whole, complete: complete,
      fonts: all.indexOf('calilog-fonts') >= 0 ? (await (await caches.open('calilog-fonts')).keys()).length : -1,
      fontKept: all.indexOf('calilog-fonts') >= 0 && !!(await (await caches.open('calilog-fonts')).match('https://fonts.gstatic.com/s/test/font-kept.woff2')),
      legacyFontKept: all.indexOf('calilog-fonts') >= 0 && !!(await (await caches.open('calilog-fonts')).match('https://fonts.gstatic.com/s/test/legacy-font.woff2')),
      foreign: all.indexOf('other-app-x') >= 0, legacy: all.indexOf('calilog-v2') >= 0,
      storedIsApp: storedIndex.indexOf('<div id="app"') >= 0 && storedIndex.indexOf('<title>CaliLog</title>') >= 0, storedChanged: storedIndex.indexOf('changed-on-server') >= 0,
      toast: toast ? toast.innerText.replace(/\\s+/g, ' ').trim() : null };`;
  /* Waits until the worker controls the page and a complete copy is stored, then reports. */
  const ready = (label) => `
    await navigator.serviceWorker.ready;
    for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await sleep(100);
    for (let i = 0; i < 200; i++) {
      let whole = false;
      for (const n of await caches.keys()) if (n.indexOf('calilog-') === 0 && n !== 'calilog-fonts' && (await (await caches.open(n)).keys()).some(r => r.url.indexOf('__calilog-complete__') >= 0)) whole = true;
      if (whole) break;
      await sleep(100);
    }
    ${snapshot(label)}`;
  /* Asks the browser to look for a new version and waits until one is waiting (or until it clearly is not). */
  const update = (label, expectWaiting) => `
    const reg0 = await navigator.serviceWorker.getRegistration();
    let error = null;
    try { await reg0.update(); } catch (e) { error = String(e); }
    for (let i = 0; i < ${expectWaiting ? 300 : 40}; i++) {
      if (reg0.waiting) break;
      if (!${expectWaiting} && !reg0.installing && i > 15) break;
      await sleep(100);
    }
    const out = await (async () => { ${snapshot(label)} })();
    out.updateError = error;
    return out;`;
  const pure = (x, letter) => !!x && x.app && x.versions === letter && x.scripts === scripts && x.page === letter;
  const brief = (x) => x && { app: x.app, v: x.versions, n: x.scripts, page: x.page, caches: x.caches, stored: x.stored, whole: x.whole, waiting: x.waiting, installing: x.installing, toast: x.toast, offlinePage: x.offlinePage };

  try {
    /* ============================== 1-5: the site as published ============================== */
    const a = await visit([
      ['eval', ready('start')],
      ['eval', `
        click('[data-shell="settings"]');
        try { await waitFor(() => { const v = document.querySelector('[data-ref="version"]'); return v && !v.hidden; }, 6000); } catch (e) { /* reported below */ }
        const v = document.querySelector('[data-ref="version"]'), b = document.querySelector('[data-action="update"]'), m = document.querySelector('[data-ref="updatemsg"]');
        const version = v ? v.textContent : null, button = b ? b.textContent : null;
        if (b) b.click();
        try { await waitFor(() => m && !m.hidden && m.textContent && !/Looking/.test(m.textContent), 15000); } catch (e) { /* reported below */ }
        return { step: 'settings', version: version, button: button, message: m ? m.textContent : null };`],
      ['goto', base + 'js/store.js'], ['eval', snapshot('after-file')],
      ['goto', base + 'other.html'], ['eval', snapshot('after-other-page')],
      ['goto', base + 'no-such-page.html'], ['eval', snapshot('after-missing-page')],
      ['eval', set('portal-on', 'portal=1')],
      ['goto', fresh()], ['eval', snapshot('during-portal')],
      ['eval', set('portal-off', 'portal=0')],
      ['eval', set('stamp-on', 'stamp=1')],
      ['goto', fresh()], ['wait', 1500], ['eval', snapshot('changed-file')],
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
    check('1 every file of this version is stored and checked, in a cache named after the version', !!s && s.whole && s.stored === appFiles && s.caches.join() === 'calilog-' + real.id, brief(s));
    const st = r.settings;
    check('1 Settings shows the version in use and can ask for updates', !!st && st.version === 'Version ' + real.id.slice(0, 8) && /Check for updates/.test(st.button || '') && /latest version/.test(st.message || ''), st || a.tail);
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
    check('3 with the server unreachable the app still starts', !!os1 && os1.app && os1.title.indexOf('CaliLog') >= 0, brief(os1) || a.tail);
    check('3 offline, the Library opens and lists every exercise', !!lib && lib.shown !== null && lib.shown === lib.inLibrary && lib.hash === '#/library', lib || a.tail);
    const ex = r.extras;
    check('4 developer pages, tools, tests, README and settings are not on the site', !!ex && Object.values(ex.status).every((code) => code === 404), ex ? ex.status : a.tail);

    const live = await node(['tools/check-live.js', base, '--from-head'], { timeout: 240000 });
    check('5 check-live.js: the served site is exactly the files of the last commit', live.status === 0, String(live.stdout || '').trim().split(/\r?\n/).slice(-4));
    sites.leak = { id: real.id, files: new Map([...real.files, ['tools/ui-kit.html', Buffer.from('<!doctype html><title>leak</title>')]]) };
    state.site = 'leak';
    const leak = await node(['tools/check-live.js', base, '--from-head'], { timeout: 240000 });
    check('5 check-live.js notices a developer page that slipped onto the site', leak.status !== 0 && /ON THE SITE\s+tools\/ui-kit\.html/.test(leak.stdout || ''), String(leak.stdout || '').trim().split(/\r?\n/).slice(-3));
    sites.drift = { id: real.id, files: new Map([...real.files, ['js/boot.js', Buffer.concat([real.files.get('js/boot.js'), Buffer.from('\n// changed after publishing\n')])]]) };
    state.site = 'drift';
    const drift = await node(['tools/check-live.js', base, '--from-head'], { timeout: 240000 });
    check('5 check-live.js notices a site file that differs, and that devices could not update to it', drift.status !== 0 && /DIFFERENT\s+js\/boot\.js/.test(drift.stdout || '') && /WRONG VERSION\s+js\/boot\.js/.test(drift.stdout || ''), String(drift.stdout || '').trim().split(/\r?\n/).slice(-4));
    sites.unfilled = { id: real.id, files: new Map([...real.files, ['sw.js', Buffer.from(swTemplate, 'utf8')]]) };
    state.site = 'unfilled';
    const unfilled = await node(['tools/check-live.js', base, '--from-head'], { timeout: 240000 });
    check('5 check-live.js notices an sw.js that was not built by the publish script', unfilled.status !== 0 && /NO VERSION/.test(unfilled.stdout || ''), String(unfilled.stdout || '').trim().split(/\r?\n/).slice(-3));

    /* ============================== 6: an update, A -> B -> C ============================== */
    reset('A');
    const b = await visit([
      ['eval', ready('first-visit')],
      ['goto', fresh()], ['eval', snapshot('second-visit')],
      ['eval', `
        await (await caches.open('other-app-x')).put('${base}belongs-to-another-app', new Response('x'));
        await (await caches.open('calilog-fonts')).put('https://fonts.gstatic.com/s/test/font-kept.woff2', new Response('f'));
        return { step: 'neighbours', names: await caches.keys() };`],
      ['eval', set('server-half-way', 'site=Bhalf')],
      ['eval', update('half-way-update', false)],
      ['goto', fresh()], ['eval', snapshot('during-half-way')],
      ['eval', `CaliApp.toast('Set deleted', { ms: 12000, action: { label: 'Undo', onTap() {} } }); return { step: 'undo-up' };`],
      ['eval', set('server-on-B', 'site=B')],
      ['eval', update('update-found', true)],
      ['wait', 17000],                                                           // the Undo notice goes after 12 s; the update notice tries every 8 s
      ['eval', `const n = document.querySelector('.toast'); return { step: 'notice-after-undo', toast: n ? n.innerText.replace(/\\s+/g, ' ').trim() : null };`],
      ['eval', `
        const t = document.querySelector('.toast'); if (t) t.remove();           // as if the notice had timed out
        const gone = !document.querySelector('.toast');
        document.dispatchEvent(new Event('visibilitychange'));                   // the app is shown again
        await sleep(300);
        const back = document.querySelector('.toast');
        return { step: 'notice-returns', gone: gone, back: back ? back.innerText.replace(/\\s+/g, ' ').trim() : null };`],
      ['goto', fresh()], ['wait', 600], ['eval', snapshot('before-switch')],
      ['eval', `const btn = document.querySelector('.toast-action'); if (btn) setTimeout(() => btn.click(), 50); return { step: 'press-reload', found: !!btn, label: btn ? btn.textContent : null };`],
      ['wait', 3500], ['eval', snapshot('after-switch')],
      ['eval', set('server-on-C', 'site=C')],
      ['eval', update('second-update', true)],
      ['eval', `
        click('[data-shell="settings"]');
        try { await waitFor(() => { const x = document.querySelector('[data-action="update"]'); return x && x.getAttribute('data-ready') === '1'; }, 8000); } catch (e) { /* reported below */ }
        const v = document.querySelector('[data-ref="version"]'), x = document.querySelector('[data-action="update"]'), m = document.querySelector('[data-ref="updatemsg"]');
        const out = { step: 'settings-ready', version: v ? v.textContent : null, button: x ? x.textContent : null, message: m ? m.textContent : null, toast: (document.querySelector('.toast') || {}).innerText || null };
        if (x && x.getAttribute('data-ready') === '1') setTimeout(() => x.click(), 50);
        return out;`],
      ['wait', 3500], ['eval', snapshot('after-settings-switch')],
      // The browser itself still keeps the start page of copy A from the very first visit (ten-minute rule). With
      // the stored files cleared, the worker must ask the server, not use that old page with newer scripts.
      ['eval', `for (const n of await caches.keys()) if (n !== 'other-app-x') await caches.delete(n); return { step: 'cleared-after-updates' };`],
      ['goto', base], ['eval', ready('after-clearing-late')],
    ]);
    reset('real');
    r = b.results;
    check('6 first and second visit run one complete copy (A)', pure(r['first-visit'], 'A') && pure(r['second-visit'], 'A') && r['second-visit'].caches.join() === 'calilog-' + sites.A.id, [brief(r['first-visit']), brief(r['second-visit'])]);
    const half = r['half-way-update'], during = r['during-half-way'];
    check('6 a server half-way through an update is refused as a whole: nothing waits, the app stays pure A', !!half && half.waiting === false && pure(during, 'A') && during.caches.indexOf('calilog-' + sites.A.id) >= 0, [brief(half), brief(during)]);
    const found = r['update-found'], before = r['before-switch'], after = r['after-switch'];
    check('6 a complete new version is downloaded and then waits, and the app stays pure A; an Undo notice on screen is not replaced', !!found && found.waiting === true && found.versions === 'A' && /Set deleted/.test(found.toast || ''), brief(found));
    const nau = r['notice-after-undo'];
    check('6 once the Undo notice is gone, the app says a new version is ready', !!nau && /new version/i.test(nau.toast || ''), nau || b.order);
    const nr = r['notice-returns'];
    check('6 the notice comes back when the app is shown again', !!nr && nr.gone === true && /new version/i.test(nr.back || ''), nr || b.order);
    check('6 opening the app again before switching still runs pure A, offers Reload, and leaves the waiting version\'s stored copy whole',
      pure(before, 'A') && before.waiting === true && /new version/i.test(before.toast || '') && !!r['press-reload'] && r['press-reload'].found === true &&
      before.complete.slice().sort().join() === ['calilog-' + sites.A.id, 'calilog-' + sites.B.id].sort().join(), [brief(before), before && before.complete, r['press-reload']]);
    check('6 after pressing Reload the app runs pure B and only B is stored', pure(after, 'B') && after.waiting === false && after.caches.join() === 'calilog-' + sites.B.id && after.whole && after.stored === appFiles, brief(after));
    check('6 the switch leaves another app\'s stored files and the stored fonts alone', !!after && after.foreign === true && after.fontKept === true, after && { foreign: after.foreign, fontKept: after.fontKept });
    const sr = r['settings-ready'], after2 = r['after-settings-switch'];
    check('6 the next update can be applied from Settings, which shows the version in use', !!sr && sr.version === 'Version ' + sites.B.id.slice(0, 8) && /Reload to update/.test(sr.button || '') && pure(after2, 'C') && after2.caches.join() === 'calilog-' + sites.C.id && after2.whole, [sr, brief(after2)]);
    const late = r['after-clearing-late'];
    check('6 with the stored files cleared after two updates, the app loads pure C, not the old start page the browser kept', pure(late, 'C') && late.whole && late.stored === appFiles, brief(late) || b.tail);

    /* ============================== 7: two releases in quick succession ============================== */
    reset('A');
    const q = await visit([
      ['eval', ready('q-start')],
      ['eval', set('q-server-B', 'site=B')],
      // Nothing asks for the update here: opening the app must be enough for the browser to find it.
      ['goto', fresh()], ['eval', `
        const reg = await navigator.serviceWorker.getRegistration();
        for (let i = 0; i < 400 && !reg.waiting; i++) await sleep(100);
        return await (async () => { ${snapshot('q-B-waiting')} })();`],
      ['eval', set('q-server-C-slow', 'site=C&slow=1')],
      ['eval', `
        const reg = await navigator.serviceWorker.getRegistration();
        await reg.update();                                   // C starts downloading, slowly
        const was = { installing: !!reg.installing, waiting: !!reg.waiting };
        if (reg.waiting) reg.waiting.postMessage({ type: 'calilog-activate' });   // B takes over meanwhile
        await sleep(1200);
        return Object.assign({ step: 'q-early-switch', controllerChanged: true }, was);`],
      ['goto', fresh()], ['eval', snapshot('q-on-B')],
      ['eval', `
        const reg = await navigator.serviceWorker.getRegistration();
        for (let i = 0; i < 400 && !reg.waiting; i++) await sleep(100);
        const out = await (async () => { ${snapshot('q-C-waiting')} })();
        return out;`],
      ['eval', set('q-offline', 'slow=0&offline=1')],
      ['goto', ctl + '/blank'], ['wait', 2500],
      ['goto', base], ['eval', snapshot('q-reopened-offline')],
      ['eval', set('q-online', 'offline=0')],
    ]);
    reset('real');
    r = q.results;
    const es = r['q-early-switch'], onB = r['q-on-B'], cw = r['q-C-waiting'], ro = r['q-reopened-offline'];
    check('7 B is found just by opening the app and waits; C starts downloading; B is told to take over meanwhile', !!r['q-B-waiting'] && r['q-B-waiting'].waiting === true && !!es && es.installing === true && es.waiting === true, [brief(r['q-B-waiting']), es]);
    check('7 the app then runs pure B while C finishes downloading and waits', pure(onB, 'B') && !!cw && cw.waiting === true && cw.versions === 'B', [brief(onB), brief(cw)]);
    check('7 reopened OFFLINE, the app runs pure C from a complete stored copy (C was not damaged by B taking over)', pure(ro, 'C') && ro.whole && ro.stored === appFiles && ro.caches.join() === 'calilog-' + sites.C.id, brief(ro) || q.tail);

    reset('A');
    const d = await visit([
      ['eval', ready('d-start')],
      ['eval', set('d-server-B-slow', 'site=B&slow=1')],
      ['eval', `
        const reg = await navigator.serviceWorker.getRegistration();
        await reg.update();                                   // B starts downloading, slowly
        await sleep(600);
        const had = (await caches.keys()).indexOf('calilog-${sites.B.id}') >= 0;
        await caches.delete('calilog-${sites.B.id}');            // its half-filled store disappears under it
        for (let i = 0; i < 900 && reg.installing; i++) await sleep(100);
        return { step: 'd-damaged', hadPartial: had, waiting: !!reg.waiting, installing: !!reg.installing };`],
      ['eval', set('d-server-B', 'slow=0')],
      ['eval', update('d-second-try', true)],
    ]);
    reset('real');
    r = d.results;
    const dm = r['d-damaged'], d2 = r['d-second-try'];
    check('7 a download whose stored files vanish half-way does not count as finished', !!dm && dm.hadPartial === true && dm.waiting === false && dm.installing === false, dm || d.tail);
    check('7 and it succeeds on the next try, with a complete stored copy', !!d2 && d2.waiting === true && d2.versions === 'A' && d2.complete.indexOf('calilog-' + sites.B.id) >= 0, [brief(d2), d2 && d2.complete] || d.tail);

    /* ============================== 8: trouble ============================== */
    reset('B');
    const t8 = await visit([
      ['eval', ready('t-start')],
      ['eval', `await (await caches.open('calilog-0000leftover')).put('${base}old-file', new Response('x')); return { step: 't-leftover', names: await caches.keys() };`],
      ['goto', base], ['wait', 800], ['eval', snapshot('t-tidied')],
      ['eval', set('t-offline', 'offline=1')],
      ['goto', base], ['eval', snapshot('t-offline-start')],
      ['eval', set('t-online', 'offline=0')],
      ['eval', `
        for (const n of await caches.keys()) await caches.delete(n);
        let left = 0;                                   // stored app files that survived (an empty cache may be re-made at once)
        for (const n of await caches.keys()) if (n !== 'calilog-fonts') left += (await (await caches.open(n)).keys()).length;
        return { step: 't-cleared', left: left };`],
      ['goto', base], ['eval', ready('t-after-clearing')],
      ['eval', set('t-offline-2', 'offline=1')],
      ['goto', base], ['eval', snapshot('t-rebuilt-offline')],
      ['eval', `for (const n of await caches.keys()) await caches.delete(n); return { step: 't-cleared-offline' };`],
      ['goto', base], ['eval', snapshot('t-no-copy-offline')],
      ['eval', set('t-online-2', 'offline=0')],
      ['goto', base], ['eval', ready('t-recovered')],
      ['eval', `for (const n of await caches.keys()) await caches.delete(n); return { step: 't-cleared-for-silence' };`],
      ['eval', set('t-stall-empty', 'stall=1')],
      ['goto', base], ['eval', `return { step: 't-silent-nothing-stored', title: document.title, text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 90), app: typeof CaliApp === 'object' };`],
      ['eval', set('t-stall-off', 'stall=0')],
      ['goto', base], ['eval', ready('t-recovered-2')],
      ['eval', set('t-stall', 'stall=1')],
      ['goto', base], ['eval', snapshot('t-server-silent')],
      ['eval', `return { step: 't-done' };`],
    ]);
    reset('real');
    r = t8.results;
    const tidied = r['t-tidied'];
    check('8 files left behind by an older version are removed the next time the app is opened', !!r['t-leftover'] && r['t-leftover'].names.indexOf('calilog-0000leftover') >= 0 && pure(tidied, 'B') && tidied.caches.join() === 'calilog-' + sites.B.id, [r['t-leftover'], brief(tidied)]);
    check('8 the app starts offline', pure(r['t-offline-start'], 'B'), brief(r['t-offline-start']) || t8.tail);
    const cleared = r['t-after-clearing'];
    check('8 after the stored files are cleared, the app loads pure B from the server and stores a complete copy again', !!r['t-cleared'] && r['t-cleared'].left === 0 && pure(cleared, 'B') && cleared.whole && cleared.stored === appFiles, [r['t-cleared'], brief(cleared)]);
    check('8 and then starts offline again', pure(r['t-rebuilt-offline'], 'B'), brief(r['t-rebuilt-offline']) || t8.tail);
    const none = r['t-no-copy-offline'];
    check('8 with no stored copy and no connection, a plain "offline" page is shown instead of a broken app', !!none && none.offlinePage === true && none.app === false, brief(none) || t8.tail);
    check('8 and the app comes back, complete, at the next start with a connection', pure(r['t-recovered'], 'B') && r['t-recovered'].whole, brief(r['t-recovered']) || t8.tail);
    const sn = r['t-silent-nothing-stored'];
    check('8 with nothing stored and a server that never answers, a "still loading" page appears instead of an endless wait', !!sn && sn.title === 'CaliLog is still loading' && sn.app === false, sn || t8.tail);
    check('8 and the app is back, complete, once the server answers again', pure(r['t-recovered-2'], 'B') && r['t-recovered-2'].whole, brief(r['t-recovered-2']) || t8.tail);
    check('8 a server that accepts connections but never answers does not stop the app from starting', pure(r['t-server-silent'], 'B') && !!r['t-done'], brief(r['t-server-silent']) || t8.tail);

    reset('B'); state.nostore = true;
    const m = await visit([
      ['eval', ready('m-start')],
      ['eval', set('m-server-C', 'site=C')],
      ['eval', `for (const n of await caches.keys()) await caches.delete(n); return { step: 'm-cleared' };`],
      ['goto', base], ['eval', snapshot('m-after')],
    ]);
    reset('real');
    r = m.results;
    check('8 when the browser itself kept an older start page but not the scripts, a start without the stored copy is still one version', pure(r['m-start'], 'B') && pure(r['m-after'], 'C'), [brief(r['m-start']), brief(r['m-after'])] || m.tail);

    /* ============================== 9: upgrade from the first published version ============================== */
    if (!sites.first) check('9 the first published version (' + FIRST_PUBLISHED.slice(0, 7) + ') is in this repository, so the upgrade can be tested', false, 'git cannot find that commit; fetch the gh-pages branch');
    else {
      reset('first');
      const t = await visit([
        ['eval', `
          await navigator.serviceWorker.ready;
          for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await sleep(100);
          let n = 0;
          for (let i = 0; i < 100; i++) { n = (await caches.keys()).indexOf('calilog-v2') >= 0 ? (await (await caches.open('calilog-v2')).keys()).length : 0; if (n >= 31) break; await sleep(100); }
          await (await caches.open('calilog-v2')).put('https://fonts.gstatic.com/s/test/legacy-font.woff2', new Response('f'));
          const fonts = (await (await caches.open('calilog-v2')).keys()).filter(q => q.url.indexOf('https://fonts.') === 0).length;
          return { step: 'old-installed', controlled: !!navigator.serviceWorker.controller, oldStored: n, oldFonts: fonts, app: typeof CaliApp === 'object' };`],
        ['eval', set('server-new', 'site=A')],
        ['goto', fresh()], ['eval', `
          const first = { app: typeof CaliApp === 'object' && !!document.querySelector('nav'), title: document.title };
          const reg = await navigator.serviceWorker.getRegistration();
          try { await reg.update(); } catch (e) { first.error = String(e); }
          for (let i = 0; i < 300 && (await caches.keys()).indexOf('calilog-v2') >= 0; i++) await sleep(100);   // the new version takes over at once and tidies up
          const out = await (async () => { ${snapshot('first-load-after-release')} })();
          out.first = first;
          return out;`],
        ['goto', fresh()], ['eval', ready('next-visit')],
        ['eval', set('t-offline', 'offline=1')],
        ['goto', base], ['eval', snapshot('next-visit-offline')],
        ['eval', set('t-online', 'offline=0')],
      ]);
      reset('real');
      r = t.results;
      const old = r['old-installed'], fl = r['first-load-after-release'], nv = r['next-visit'];
      check('9 a device on the first published version: installed as that version stored it', !!old && old.controlled && old.app && old.oldStored >= 31, old || t.tail);
      check('9 its first start after this release works, and the new version replaces the old worker at once', !!fl && !!fl.first && fl.first.app === true && fl.legacy === false && fl.whole && fl.caches.join() === 'calilog-' + sites.A.id && fl.waiting === false, fl && { first: fl.first, legacy: fl.legacy, caches: fl.caches, whole: fl.whole, waiting: fl.waiting } || t.tail);
      check('9 the fonts the old version had stored are kept', !!old && old.oldFonts >= 1 && !!fl && fl.legacyFontKept === true, [old && old.oldFonts, fl && { fonts: fl.fonts, kept: fl.legacyFontKept }]);
      check('9 the very next visit, without closing the app, runs the pure new version', pure(nv, 'A') && nv.whole && nv.stored === appFiles && nv.legacy === false, brief(nv) || t.tail);
      check('9 and it starts offline', pure(r['next-visit-offline'], 'A'), brief(r['next-visit-offline']) || t.tail);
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
