#!/usr/bin/env node
/*
 * tools/test-site.js  -  tests the site exactly as it will be published.
 *
 * Run:  node tools/test-site.js      (needs Microsoft Edge or Google Chrome, like tools/browser.js)
 *
 * Builds the public site from the last commit the way tools/publish.js does, serves it from a temporary folder
 * under /calilog/ with GitHub Pages' caching header, and drives a real browser through it:
 *   1. the app starts under the sub-folder; the service worker controls it and has stored every file
 *   2. the stored offline start page stays the app after: opening another file of the site as a page, opening
 *      another html page, opening a page that does not exist, and getting a foreign page (such as a network's
 *      sign-in page) back from the start address
 *   3. with the server unreachable the app still starts and shows the Library
 *   4. developer pages, tools, tests, the README and settings are not part of the site
 *   5. tools/check-live.js agrees that the served site is exactly the files of the last commit, and nothing else
 * Uncommitted changes are NOT tested (the site is built from the last commit); a note is printed when there are any.
 * Prints one line per check and exits with code 1 when any failed. No dependencies.
 * Set DEBUG_SITE=1 to also print everything the browser run reported.
 */
'use strict';
const cp = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const publish = require('./publish.js');

const ROOT = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'calilog-site-'));
const siteDir = path.join(tmp, 'calilog');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};

let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('ok   ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail === undefined ? '' : '  -- ' + JSON.stringify(detail))); }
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

async function main() {
  // ---- build
  const dirty = cp.execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (dirty) console.log('note: there are uncommitted changes; they are not part of this test (the site is built from the last commit).');
  const built = await node(['tools/publish.js', '--out', siteDir]);
  check('the site builds from the last commit', built.status === 0, (built.stderr || built.stdout || '').trim().split('\n').slice(0, 5));
  if (built.status !== 0) return;
  const files = publish.siteFiles('HEAD');
  // A second html page that is NOT the app's start page, only for check 2 (removed again before check 5). It even
  // carries the app's root element, so only the "start address" rule can keep it out of the stored start page.
  fs.writeFileSync(path.join(siteDir, 'other.html'), '<!doctype html><title>Another page</title><div id="app"></div><p>This is not the start page.</p>');

  // ---- serve it like GitHub Pages: a sub-folder, a ten-minute caching header, an html page for unknown paths.
  // Two switches for the tests: "offline" drops every connection; "portal" answers everything with a foreign page.
  // "stamp" adds a marker to the start page, as a new version of it would.
  let offline = false, portal = false, stamp = false;
  const site = http.createServer((req, res) => {
    if (offline) { req.socket.destroy(); return; }
    if (portal) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('<!doctype html><title>Sign in</title><h1>Sign in to use this network</h1>'); return; }
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { res.writeHead(400); res.end(); return; }
    let file = path.normalize(path.join(tmp, p));
    if (p.endsWith('/')) file = path.join(file, 'index.html');
    if (!p.startsWith('/calilog/') || !file.startsWith(siteDir + path.sep)) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<h1>404</h1>'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<h1>404</h1>'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
      res.end(stamp && file === path.join(siteDir, 'index.html') ? Buffer.concat([data, Buffer.from('\n<!-- newer-copy -->\n')]) : data);
    });
  });
  const control = http.createServer((req, res) => {      // lets the page flip the switches
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/offline') offline = u.searchParams.get('on') === '1';
    if (u.pathname === '/portal') portal = u.searchParams.get('on') === '1';
    if (u.pathname === '/stamp') stamp = u.searchParams.get('on') === '1';
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ offline: offline, portal: portal }));
  });
  const sitePort = await listen(site), controlPort = await listen(control);
  const base = 'http://127.0.0.1:' + sitePort + '/calilog/';
  const ctl = 'http://127.0.0.1:' + controlPort;

  try {
    // ---- the page-side steps (each is the body of an async function run in the page by tools/browser.js)
    /* Reads the stored offline start page for two seconds; reports at once if it ever stops being the app. */
    const index = (label) => `
        let last = null;
        for (let i = 0; i < 10; i++) {
          const name = (await caches.keys()).find(n => n.indexOf('calilog-') === 0);
          const hit = name ? await (await caches.open(name)).match('${base}index.html') : null;
          const body = hit ? await hit.text() : '';
          last = { step: 'index:${label}', here: location.pathname, type: hit ? hit.headers.get('Content-Type') : null, isApp: body.indexOf('<div id="app"') >= 0 && body.indexOf('<title>CaliLog</title>') >= 0, length: body.length };
          if (!last.isApp) return last;
          await sleep(200);
        }
        return last;`;
    const flip = (label, what, on) => `return Object.assign({ step: '${label}' }, await (await fetch('${ctl}/${what}?on=${on}', { cache: 'no-store' })).json());`;
    const steps = {
      start: `
        const reg = await navigator.serviceWorker.ready;
        for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await sleep(100);
        let name = null, urls = [];
        for (let i = 0; i < 100; i++) {
          name = (await caches.keys()).find(n => n.indexOf('calilog-') === 0) || null;
          urls = name ? (await (await caches.open(name)).keys()).map(r => r.url) : [];
          if (urls.length >= ${files.length}) break;
          await sleep(100);
        }
        const here = location.origin + '/calilog/';
        return { step: 'start', scope: reg.scope, controlled: !!navigator.serviceWorker.controller, cacheName: name,
          inside: urls.filter(u => u.indexOf(here) === 0).length, outside: urls.filter(u => u.indexOf(location.origin) === 0 && u.indexOf(here) !== 0).length,
          title: document.title, app: typeof CaliApp === 'object', manifest: (document.querySelector('link[rel=manifest]') || {}).href || null };`,
      afterFile: index('after-file'),
      afterOther: index('after-other-page'),
      afterMissing: index('after-missing-page'),
      portalOn: flip('portal-on', 'portal', 1),
      afterPortal: `
        const seen = { title: document.title, app: typeof CaliApp === 'object' };
        const r = await (async () => { ${index('after-portal')} })();
        r.pageWasPortal = seen.title === 'Sign in' && !seen.app;
        return r;`,
      portalOff: flip('portal-off', 'portal', 0),
      afterBack: index('after-back'),
      stampOn: flip('stamp-on', 'stamp', 1),
      stampOff: flip('stamp-off', 'stamp', 0),
      refreshed: `
        let has = false;
        for (let i = 0; i < 20 && !has; i++) {
          const name = (await caches.keys()).find(n => n.indexOf('calilog-') === 0);
          const hit = name ? await (await caches.open(name)).match('${base}index.html') : null;
          has = !!hit && (await hit.text()).indexOf('newer-copy') >= 0;
          if (!has) await sleep(150);
        }
        // the marker is a comment after </html>, so it hangs off the document itself
        const onPage = Array.from(document.childNodes).some(n => n.nodeType === 8 && String(n.data).indexOf('newer-copy') >= 0);
        return { step: 'refreshed', has: has, pageHasIt: onPage, app: typeof CaliApp === 'object' };`,
      off: flip('switch-off', 'offline', 1),
      on: flip('switch-on', 'offline', 0),
      offlineStart: `
        try { await waitFor(() => typeof CaliApp === 'object' && document.querySelector('nav'), 8000); } catch (e) { /* reported below */ }
        let net = 'reachable';
        try { await fetch('${base}manifest.json?probe=' + Date.now(), { cache: 'no-store' }); } catch (e) { net = 'unreachable'; }
        return { step: 'offline-start', app: typeof CaliApp === 'object', title: document.title, nav: !!document.querySelector('nav'), net: net };`,
      library: `
        try { await waitFor(() => /\\d+ exercises/.test(document.body.innerText), 8000); } catch (e) { /* reported below */ }
        const m = /(\\d+) exercises/.exec(document.body.innerText);
        const lib = typeof CaliLib === 'object' && CaliLib.EXERCISES ? (Array.isArray(CaliLib.EXERCISES) ? CaliLib.EXERCISES.length : Object.keys(CaliLib.EXERCISES).length) : null;
        return { step: 'offline-library', shown: m ? Number(m[1]) : null, inLibrary: lib, hash: location.hash };`,
      extras: `
        const out = {};
        for (const f of ['tools/contact-sheet.html', 'tools/ui-kit.html', 'tools/serve.js', 'tools/test-store.js', 'README.md', '.claude/launch.json', '.gitignore']) {
          out[f] = (await fetch('${base}' + f, { cache: 'no-store' })).status;
        }
        return { step: 'extras', status: out };`,
    };
    const stepFile = {};
    for (const [k, code] of Object.entries(steps)) { stepFile[k] = path.join(tmp, 'step-' + k + '.js'); fs.writeFileSync(stepFile[k], code); }

    const run = await node(['tools/browser.js', base, '--timeout', '150000',
      '--eval', stepFile.start,
      // Between the steps of check 2 the start page is visited again (with a query, so the server is really asked):
      // a broken rule then fails its own step only, not the ones after it.
      '--goto', base + 'js/store.js', '--eval', stepFile.afterFile,              // another file of the site, opened as a page
      '--goto', base + '?again=1', '--wait', '400',
      '--goto', base + 'other.html', '--eval', stepFile.afterOther,              // another html page (status 200)
      '--goto', base + '?again=2', '--wait', '400',
      '--goto', base + 'no-such-page.html', '--eval', stepFile.afterMissing,     // a page that does not exist (status 404)
      '--goto', base + '?again=3', '--wait', '400',
      '--eval', stepFile.portalOn,
      '--goto', base + '?via=portal-test', '--eval', stepFile.afterPortal,      // the start address answers with a foreign page (the query makes the browser ask the server instead of using its own stored copy)
      '--eval', stepFile.portalOff,
      '--goto', base + '?again=4', '--eval', stepFile.afterBack,
      '--eval', stepFile.stampOn,
      '--goto', base + '?via=newer-copy-test', '--eval', stepFile.refreshed,     // a newer start page must replace the stored one
      '--eval', stepFile.stampOff,
      '--eval', stepFile.off,
      '--goto', base, '--eval', stepFile.offlineStart,          // an ordinary visit (the driver's --reload is a hard reload, which skips the service worker)
      '--hash', 'library', '--eval', stepFile.library,
      '--eval', stepFile.on,
      '--eval', stepFile.extras], { timeout: 180000 });
    offline = false; portal = false; stamp = false;             // whatever happened in the browser, the server is back to normal
    fs.rmSync(path.join(siteDir, 'other.html'), { force: true });
    if (process.env.DEBUG_SITE) console.log(String(run.stdout || '') + String(run.stderr || ''));
    const results = {};
    const order = [];
    for (const line of String(run.stdout || '').split(/\r?\n/)) {
      const m = /^\[eval\] (\{.*\})\s*$/.exec(line);
      if (!m) continue;
      try { const o = JSON.parse(m[1]); results[o.step] = o; order.push(o.step); } catch (e) { /* not one of ours */ }
    }
    const tail = String(run.stdout || '').split(/\r?\n/).filter((l) => /^\[(exception|console\.error)\]/.test(l)).slice(0, 4).concat(String(run.stderr || '').trim().split(/\r?\n/).slice(-3));

    const s = results.start;
    check('1 the app starts under /calilog/ and the service worker controls it', !!s && s.app && s.controlled && s.scope === base && s.title.indexOf('CaliLog') >= 0, s || tail);
    check('1 the web app manifest is linked from inside the sub-folder', !!s && s.manifest === base + 'manifest.json', s && s.manifest);
    check('1 every site file is stored for offline use, and nothing outside the sub-folder', !!s && s.inside >= files.length && s.outside === 0, s && { stored: s.inside, expected: files.length, outside: s.outside });
    const stays = (key, where) => { const r = results['index:' + key]; return [!!r && r.isApp && /^text\/html/i.test(r.type || '') && (!where || r.here === where), r || order]; };
    let c = stays('after-file', '/calilog/js/store.js');
    check('2 opening another site file as a page leaves the stored start page alone', c[0], c[1]);
    c = stays('after-other-page', '/calilog/other.html');
    check('2 opening another html page leaves the stored start page alone', c[0], c[1]);
    c = stays('after-missing-page', '/calilog/no-such-page.html');
    check('2 a page that does not exist leaves the stored start page alone', c[0], c[1]);
    c = stays('after-portal', '/calilog/');
    check('2 a foreign page answered at the start address is not stored as the start page', c[0] && c[1].pageWasPortal === true, c[1]);
    c = stays('after-back', '/calilog/');
    check('2 the stored start page is still the app after coming back', c[0], c[1]);
    const fresh = results.refreshed;
    check('2 a newer start page from the server replaces the stored one', !!fresh && fresh.has === true && fresh.pageHasIt === true && fresh.app === true, fresh || order);
    const off = results['switch-off'], os1 = results['offline-start'], lib = results['offline-library'];
    check('3 the test really cut the connection', !!off && off.offline === true && !!os1 && os1.net === 'unreachable', [off, os1 && os1.net]);
    check('3 with the server unreachable the app still starts', !!os1 && os1.app && os1.nav && os1.title.indexOf('CaliLog') >= 0, os1 || tail);
    check('3 offline, the Library opens and lists every exercise', !!lib && lib.shown !== null && lib.shown === lib.inLibrary && lib.hash === '#/library', lib || tail);
    const ex = results.extras;
    check('4 developer pages, tools, tests, README and settings are not on the site', !!ex && Object.values(ex.status).every((code) => code === 404), ex ? ex.status : tail);

    const live = await node(['tools/check-live.js', base, '--from-head']);
    check('5 check-live.js: the served site is exactly the files of the last commit', live.status === 0, String(live.stdout || '').trim().split(/\r?\n/).slice(-4));

    // check-live.js must also notice a file that should not be public, and a file that differs
    fs.mkdirSync(path.join(siteDir, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(siteDir, 'tools', 'ui-kit.html'), '<!doctype html><title>leak</title>');
    const leak = await node(['tools/check-live.js', base, '--from-head']);
    check('5 check-live.js notices a developer page that slipped onto the site', leak.status === 1 && /ON THE SITE\s+tools\/ui-kit\.html/.test(leak.stdout || ''), String(leak.stdout || '').trim().split(/\r?\n/).slice(-3));
    fs.rmSync(path.join(siteDir, 'tools'), { recursive: true, force: true });
    fs.appendFileSync(path.join(siteDir, 'js', 'boot.js'), '\n// changed after publishing\n');
    const drift = await node(['tools/check-live.js', base, '--from-head']);
    check('5 check-live.js notices a site file that differs from the commit', drift.status === 1 && /DIFFERENT\s+js\/boot\.js/.test(drift.stdout || ''), String(drift.stdout || '').trim().split(/\r?\n/).slice(-3));
  } finally {
    site.close(); control.close();
    if (typeof site.closeAllConnections === 'function') { site.closeAllConnections(); control.closeAllConnections(); }
  }
}

main().catch((e) => { failed++; console.log('FAIL the test itself broke  -- ' + (e && e.stack || e)); }).then(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* a leftover temp folder is harmless */ }
  console.log('\n' + (passed + failed) + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
});
