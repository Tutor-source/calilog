#!/usr/bin/env node
/*
 * tools/check-live.js  -  is the public site exactly what was published, and nothing else?
 *
 *   node tools/check-live.js                    check this repository's site (address worked out from "origin")
 *   node tools/check-live.js <site address>     check another address, e.g. a local copy
 *   node tools/check-live.js --wait 300         keep trying for up to 300 seconds (GitHub needs a minute or two
 *                                               after a push before the new files are served)
 *   node tools/check-live.js <address> --from-head   compare with what tools/publish.js would build from the last
 *                                               commit, not with the gh-pages branch (tools/test-site.js uses this)
 *
 * 1. The gh-pages branch must hold the app's files and nothing else, and be the same online as on this computer.
 * 2. Every file on it is fetched from the site and compared byte for byte.
 * 3. The list of files inside the served sw.js (its BUILD) must describe exactly the files that are served.
 * 4. Every other file of the project (developer pages, tools, tests, README, settings) must NOT be on the site.
 * 5. Prints the caching headers of the start page, and says when main has changes that are not published yet.
 * Exit code 0 = the site holds exactly the published files and nothing else.
 * No dependencies. Needs git and Node 18 or newer (built-in fetch).
 */
'use strict';
const cp = require('child_process');
const crypto = require('crypto');
const path = require('path');
const publish = require('./publish.js');

const ROOT = path.resolve(__dirname, '..');
const BRANCH = 'gh-pages';
const REQUEST_MS = parseInt(process.env.CHECK_LIVE_TIMEOUT_MS, 10) || 15000;   // one request may take this long, then it counts as failed
const args = process.argv.slice(2);
const value = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
let base = args.find((a) => /^https?:\/\//i.test(a)) || publish.siteAddress();
if (!base) { console.error('check-live: give the site address, e.g. node tools/check-live.js https://name.github.io/calilog/'); process.exit(2); }
if (!base.endsWith('/')) base += '/';
const waitSeconds = parseInt(value('--wait', '0'), 10) || 0;
const fromHead = args.includes('--from-head');
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function git(a, encoding) {
  return cp.execFileSync('git', a, { cwd: ROOT, encoding: encoding === undefined ? 'utf8' : encoding, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}
function gitOk(a) { try { return git(a).trim(); } catch (e) { return null; } }

/* The online gh-pages commit, asked for once per run; null when there is no origin or it cannot be reached. */
let fetched = false;
function onlineBranch() {
  if (!fetched) {
    fetched = true;
    cp.spawnSync('git', ['fetch', '--quiet', 'origin', BRANCH], { cwd: ROOT, stdio: 'ignore', timeout: 30000, env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }) });
  }
  return gitOk(['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + BRANCH]);
}

let serial = 0;
async function get(rel) {
  const url = base + rel + (rel.includes('?') ? '&' : '?') + 'check=' + process.pid + '-' + (++serial);   // a fresh address each time, so no stale copy is read
  const res = await fetch(url, { cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(REQUEST_MS) });
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()), headers: res.headers };
}

/* The BUILD object inside a finished sw.js, or null. */
function readBuild(sw) {
  const m = /\/\*BUILD\*\/([\s\S]*?)\/\*BUILD\*\//.exec(String(sw));
  if (!m) return null;
  try { const b = JSON.parse(m[1]); return b && typeof b === 'object' && b.files && typeof b.files === 'object' ? b : null; } catch (e) { return null; }
}

async function once() {
  let published, want;                       // the names that should be served, and the bytes each should have
  const problems = [];
  let fromMain = null;
  try { fromMain = publish.buildSite('HEAD'); } catch (e) { if (fromHead) throw e; }
  if (fromHead) {
    published = [...fromMain.files.keys()].sort().concat('.nojekyll');
    want = (f) => fromMain.files.get(f);
  } else {
    if (!gitOk(['rev-parse', '-q', '--verify', 'refs/heads/' + BRANCH])) return ['there is no local ' + BRANCH + ' branch yet: run node tools/publish.js first'];
    published = git(['ls-tree', '-r', '--name-only', BRANCH]).split(/\r?\n/).filter(Boolean);
    want = (f) => git(['show', BRANCH + ':' + f], null);
    // The branch itself must hold the app and nothing else (it could have been changed by hand).
    try {
      const app = new Set(publish.siteFiles(BRANCH).concat('.nojekyll'));
      published.filter((f) => !app.has(f)).forEach((f) => problems.push('ON THE BRANCH    ' + f + '  (' + BRANCH + ' holds a file the app does not need; it must not be public)'));
    } catch (e) { problems.push('BROKEN BRANCH    ' + BRANCH + ': ' + String(e.message).split('\n')[0]); }
    // What is online must be this same branch (it could have been pushed from another computer, or changed there).
    const online = onlineBranch();
    const local = gitOk(['rev-parse', BRANCH]);
    if (online && online !== local) problems.push('BRANCH DIFFERS   ' + BRANCH + ' online (' + online.slice(0, 7) + ') is not the local one (' + local.slice(0, 7) + '): it was changed elsewhere, or the last publish was not pushed');
  }
  const siteList = published.filter((f) => f !== '.nojekyll');
  const served = new Map();                  // name -> the bytes the site answered with
  let same = 0, silent = 0;
  const unreachable = () => { if (++silent >= 3) { problems.push('NOT ANSWERING    three requests in a row failed; stopped this round'); return true; } return false; };
  for (const f of siteList) {
    let r;
    try { r = await get(f); silent = 0; } catch (e) { problems.push('COULD NOT FETCH  ' + f + '  (' + e.message + ')'); if (unreachable()) return problems; continue; }
    if (r.status !== 200) { problems.push('HTTP ' + r.status + '         ' + f); continue; }
    served.set(f, r.body);
    const expected = want(f);
    if (Buffer.compare(expected, r.body) === 0) same++;
    else problems.push('DIFFERENT        ' + f + '  (published ' + expected.length + ' bytes, site ' + r.body.length + ' bytes)');
  }
  try {
    const r = await get('');
    if (r.status !== 200) problems.push('HTTP ' + r.status + '         the site address itself');
    else if (Buffer.compare(want('index.html'), r.body) !== 0) problems.push('DIFFERENT        the site address does not answer with the published index.html');
    console.log('start page: HTTP ' + r.status + ' | cache-control: ' + (r.headers.get('cache-control') || '-') + ' | last-modified: ' + (r.headers.get('last-modified') || '-'));
  } catch (e) { problems.push('COULD NOT FETCH  the site address  (' + e.message + ')'); }

  // The served sw.js lists the files of this version with their SHA-256: it must describe what is really served.
  let version = '-';
  if (served.has('sw.js')) {
    const build = readBuild(served.get('sw.js'));
    if (!build || !build.id) problems.push('NO VERSION       the served sw.js has no filled-in BUILD list (it was not built by tools/publish.js)');
    else {
      version = build.id;
      const listed = Object.keys(build.files).sort(), expected = siteList.filter((f) => f !== 'sw.js').sort();
      if (listed.join('\n') !== expected.join('\n')) problems.push('WRONG LIST       sw.js lists ' + listed.length + ' files, the site has ' + expected.length + ' besides sw.js');
      for (const f of listed) if (served.has(f) && sha256(served.get(f)) !== build.files[f]) problems.push('WRONG VERSION    ' + f + '  (sw.js expects other content than the site serves; devices could not update)');
    }
  }

  const everything = git(['ls-tree', '-r', '--name-only', 'HEAD']).split(/\r?\n/).filter(Boolean);
  const extras = everything.filter((f) => !siteList.includes(f) && f !== '.nojekyll');
  const found = [];
  silent = 0;
  for (const f of extras) {
    try { if ((await get(f)).status === 200) found.push(f); silent = 0; } catch (e) { if (unreachable()) return problems; }
  }
  console.log('published files identical on the site: ' + same + ' of ' + siteList.length + '  (version ' + version + ')');
  console.log('other project files: ' + extras.length + ', found on the site: ' + found.length + (found.length ? '  -> ' + found.join(', ') : ''));
  found.forEach((f) => problems.push('ON THE SITE      ' + f + '  (not part of the app; it must not be public)'));

  // Is main ahead of what was published?
  if (!fromHead && fromMain) {
    const now = [...fromMain.files.keys()];
    const behind = now.filter((f) => !published.includes(f) || Buffer.compare(fromMain.files.get(f), want(f)) !== 0);
    const gone = siteList.filter((f) => !fromMain.files.has(f));
    if (behind.length || gone.length) console.log('note: main has changes that are not published yet (' + behind.concat(gone).slice(0, 6).join(', ') + (behind.length + gone.length > 6 ? ', ...' : '') + '). Run node tools/publish.js to publish them.');
  }
  return problems;
}

(async () => {
  const deadline = process.hrtime.bigint() + BigInt(waitSeconds) * 1000000000n;
  for (;;) {
    let problems;
    try { problems = await once(); } catch (e) { problems = ['ERROR  ' + e.message]; }
    if (!problems.length) { console.log('OK  ' + base + ' is exactly the published site'); process.exit(0); }
    if (process.hrtime.bigint() >= deadline) { problems.forEach((p) => console.log(p)); console.log('NOT OK  ' + problems.length + ' problem(s) at ' + base); process.exit(1); }
    console.log('... ' + problems.length + ' problem(s) so far, trying again in 15 s (first: ' + problems[0].replace(/\s+/g, ' ').trim() + ')');
    await new Promise((r) => setTimeout(r, 15000));
  }
})();
