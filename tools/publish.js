#!/usr/bin/env node
/*
 * tools/publish.js  -  put the app online (GitHub Pages) without publishing anything else.
 *
 *   node tools/publish.js              build the site from the last commit, update the gh-pages branch,
 *                                      then push main and gh-pages
 *   node tools/publish.js --no-push    update the local gh-pages branch only
 *   node tools/publish.js --out DIR    write the site's files into DIR (to test them locally); changes no branch
 *   node tools/publish.js --list       print the list of files that make up the site
 * Any other option stops the script before it does anything.
 *
 * The public site is the gh-pages branch. It holds ONLY what the app needs to run: index.html, every file
 * index.html loads, the manifest and its icons, sw.js, and an empty .nojekyll (so GitHub serves the files as they
 * are). Developer pages, tools, tests, the README and settings stay in main and never reach the site. This matters:
 * every page on the site shares the app's saved data, including the GitHub token used for sync, so nothing but the
 * app belongs there.
 *
 * Everything is taken from the last commit (HEAD), never from the working folder, so what goes online is exactly
 * what was committed and tested. Uncommitted changes stop a publish.
 *
 * Versions: the one file that is not copied as it is, is sw.js. Its BUILD placeholder is filled in with an id for
 * this version and the SHA-256 of every other file of the site. The service worker uses that list to download one
 * complete, checked set of files and to serve only that set, so a device never runs a mix of two versions and gets
 * a new version as a whole (see the header of sw.js). Nothing has to be numbered by hand: any change to any file
 * gives a new id.
 *
 * Identity: the repository is public, so every commit that goes online must be signed with a GitHub private relay
 * address (<id>+<name>@users.noreply.github.com) and with that same <name> as the author name, and its message must
 * not contain any other email address. A personal name or email address never ends up in the public history that
 * way. The publish commit copies the identity of the last commit on main. --allow-email switches these checks off.
 *
 * Time zone: a commit made in local time carries the offset of the place it was made in (+0700, -0500, ...), and that
 * would be readable in the public history. Commits in this repository are made in UTC (TZ=UTC git commit ...); a
 * commit that is not online yet and carries another offset, as author or as committer, stops the publish before
 * anything is built or pushed. --allow-timezone publishes anyway. (The publish commit itself is always in UTC.)
 * Test: node tools/test-publish.js
 *
 * After publishing:  node tools/check-live.js --wait 300
 * No dependencies. Needs git and Node 18 or newer.
 */
'use strict';
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const BRANCH = 'gh-pages';
const MAIN = 'main';

function git(args, opts) {
  return cp.execFileSync('git', args, Object.assign({ cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }, opts || {}));
}
function gitOk(args, opts) {
  try { return git(args, Object.assign({ stdio: ['ignore', 'pipe', 'ignore'] }, opts || {})).trim(); } catch (e) { return null; }
}
class Stop extends Error {}
function stop(message) { throw new Stop(message); }
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/* ---------------------------------------------------------------------------------------- the file list */

/** Local files a page loads through <script src> and <link rel="stylesheet|icon|apple-touch-icon|manifest" href>. */
function pageFiles(html) {
  const out = [];
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of text.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const tag = m[0];
    const isScript = /^<script/i.test(tag);
    const a = (isScript ? /\bsrc\s*=\s*["']([^"']+)["']/i : /\bhref\s*=\s*["']([^"']+)["']/i).exec(tag);
    if (!a) continue;
    const url = a[1].replace(/&amp;/g, '&');
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue;                       // another site (the web fonts)
    if (!isScript && !/\brel\s*=\s*["'](?:stylesheet|icon|apple-touch-icon|manifest)["']/i.test(tag)) continue;
    if (url.startsWith('/')) stop('index.html refers to "' + url + '" from the site root; use a relative path (the site lives in a sub-folder).');
    out.push(url.split('#')[0].split('?')[0].replace(/^\.\//, ''));
  }
  return out;
}

/**
 * The files that make up the public site at a commit: sorted, unique, relative paths (without .nojekyll, which is
 * added when the site is built). Throws Stop when a file the app needs is missing from the commit.
 */
function siteFiles(ref) {
  ref = ref || 'HEAD';
  const show = (file) => git(['show', ref + ':' + file]);
  const tracked = new Set(git(['ls-tree', '-r', '--name-only', ref]).split(/\r?\n/).filter(Boolean));
  for (const need of ['index.html', 'manifest.json', 'sw.js']) if (!tracked.has(need)) stop(need + ' is not in ' + ref + '.');
  let manifest;
  try { manifest = JSON.parse(show('manifest.json')); } catch (e) { stop('manifest.json cannot be read as JSON.'); }
  const icons = (Array.isArray(manifest.icons) ? manifest.icons : []).map((i) => String(i.src || '').replace(/^\.\//, '')).filter(Boolean);
  const list = [...new Set(['index.html'].concat(pageFiles(show('index.html')), ['manifest.json'], icons, ['sw.js']))].sort();
  const missing = list.filter((f) => !tracked.has(f));
  if (missing.length) stop('these files are needed by the app but are not in ' + ref + ' with exactly this spelling: ' + missing.join(', '));
  return list;
}

/* ---------------------------------------------------------------------------------------- building */

const MARK = '/*BUILD*/';
const PLACEHOLDER = /\/\*BUILD\*\/[\s\S]*?\/\*BUILD\*\//;

/**
 * The BUILD object inside an sw.js (finished or not), or null when it is not there in the one form the worker can
 * read: "const BUILD = <marker>{ ... }<marker>" with the marker appearing exactly twice in the whole file.
 */
function readBuild(sw) {
  const text = String(sw);
  if (text.split(MARK).length - 1 !== 2) return null;
  const m = /const BUILD = \/\*BUILD\*\/([\s\S]*?)\/\*BUILD\*\/;/.exec(text);
  if (!m) return null;
  let build;
  try { build = JSON.parse(m[1]); } catch (e) { return null; }           // the placeholder is written as JSON
  return build && typeof build === 'object' && build.files && typeof build.files === 'object' ? build : null;
}

/**
 * Fills in sw.js for one exact set of files. files: Map of path -> Buffer for every file of the site except sw.js.
 * Returns { id, sw } where sw is the finished sw.js as a Buffer. The same files and template always give the same
 * result. Stops unless the result is a working script that carries exactly this list.
 */
function stampSite(files, swTemplate) {
  const text = String(swTemplate);
  if (!readBuild(text)) stop('sw.js must contain  const BUILD = ' + MARK + '{ "id": null, "files": {} }' + MARK + ';  once, and the marker ' + MARK + ' nowhere else.');
  const hashes = {};
  for (const name of [...files.keys()].sort()) hashes[name] = sha256(files.get(name));
  const id = sha256(JSON.stringify(hashes) + '\n' + sha256(Buffer.from(text, 'utf8'))).slice(0, 16);
  const build = JSON.stringify({ id: id, files: hashes }, null, 1).replace(/\n */g, ' ');
  const sw = text.replace(PLACEHOLDER, () => MARK + build + MARK);
  // Read it back the way the worker's users do, and make sure it is still a script.
  const back = readBuild(sw);
  if (!back || back.id !== id || JSON.stringify(back.files) !== JSON.stringify(hashes)) stop('the finished sw.js does not carry the list of files; nothing was built.');
  tryWorker(sw, id);
  return { id: id, sw: Buffer.from(sw, 'utf8') };
}

/**
 * Loads the finished sw.js once with stand-ins for the browser, the way a browser would: it must not fail while
 * loading, must listen for install, activate, fetch and message, and must answer the version question with this id.
 * A worker that cannot even start would leave every device on its old version for ever, so nothing is built then.
 */
function tryWorker(sw, id) {
  const handlers = {};
  const never = () => new Promise(() => {});
  const sandbox = {
    self: {
      addEventListener: (type, fn) => { handlers[type] = fn; },
      registration: { scope: 'https://example.invalid/calilog/', installing: null, waiting: null },
      location: { href: 'https://example.invalid/calilog/sw.js', origin: 'https://example.invalid' },
      skipWaiting: never, clients: { claim: never },
    },
    caches: { open: never, keys: never, has: never, delete: never, match: never },
    crypto: { subtle: { digest: never } },
    fetch: never, Request: function () {}, Response: function () {}, URL: URL,
    setTimeout: () => 0, clearTimeout: () => {}, console: { log() {}, warn() {}, error() {} },
  };
  try { vm.runInNewContext(sw, sandbox, { filename: 'sw.js', timeout: 2000 }); }
  catch (e) { stop('the finished sw.js fails as soon as it is loaded (' + e.message + '); nothing was built.'); }
  const silent = ['install', 'activate', 'fetch', 'message'].filter((type) => typeof handlers[type] !== 'function');
  if (silent.length) stop('the finished sw.js does not listen for: ' + silent.join(', ') + '; nothing was built.');
  let answer = null;
  try { handlers.message({ data: { type: 'calilog-version' }, ports: [{ postMessage: (m) => { answer = m; } }] }); }
  catch (e) { stop('the finished sw.js fails when asked for its version (' + e.message + '); nothing was built.'); }
  if (!answer || answer.id !== id) stop('the finished sw.js does not know its own version (it answered ' + JSON.stringify(answer) + ', expected "' + id + '"); nothing was built.');
}

/** The whole site at a commit: { id, files: Map path -> Buffer } with the finished sw.js (and without .nojekyll). */
function buildSite(ref) {
  ref = ref || 'HEAD';
  const files = new Map();
  for (const f of siteFiles(ref)) if (f !== 'sw.js') files.set(f, git(['show', ref + ':' + f], { encoding: 'buffer' }));
  const stamped = stampSite(files, git(['show', ref + ':sw.js']));
  files.set('sw.js', stamped.sw);
  return { id: stamped.id, files: files };
}

/** Writes a git tree holding exactly the site (plus an empty .nojekyll) and returns its id. */
function buildTree(ref, site) {
  const index = path.join(os.tmpdir(), 'calilog-publish-' + process.pid + '.index');
  const env = Object.assign({}, process.env, { GIT_INDEX_FILE: index });
  try {
    git(['read-tree', '--empty'], { env });
    const entries = new Map();
    for (const line of git(['ls-tree', '-r', ref]).split(/\r?\n/).filter(Boolean)) {
      const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/.exec(line);
      if (m) entries.set(m[3], m[1] + ',' + m[2]);
    }
    for (const f of site.files.keys()) {
      if (f === 'sw.js') continue;
      git(['update-index', '--add', '--cacheinfo', entries.get(f) + ',' + f], { env });
    }
    const sw = git(['hash-object', '-w', '--stdin'], { input: site.files.get('sw.js') }).trim();
    git(['update-index', '--add', '--cacheinfo', '100644,' + sw + ',sw.js'], { env });
    const empty = git(['hash-object', '-w', '--stdin'], { input: '' }).trim();
    git(['update-index', '--add', '--cacheinfo', '100644,' + empty + ',.nojekyll'], { env });
    const tree = git(['write-tree'], { env }).trim();
    // The tree must be the site and nothing else, with the finished sw.js in it.
    const names = git(['ls-tree', '-r', '--name-only', tree]).split(/\r?\n/).filter(Boolean).sort();
    const expected = [...site.files.keys(), '.nojekyll'].sort();
    if (names.join('\n') !== expected.join('\n') || Buffer.compare(git(['cat-file', 'blob', tree + ':sw.js'], { encoding: 'buffer' }), site.files.get('sw.js')) !== 0) {
      stop('the site that was put together is not the site that was built; nothing was published.');
    }
    return tree;
  } finally {
    try { fs.unlinkSync(index); } catch (e) { /* nothing to remove */ }
  }
}

function writeOut(site, dir) {
  const out = path.resolve(dir);
  if (fs.existsSync(out) && fs.readdirSync(out).length) stop('the folder ' + out + ' is not empty; give an empty or new folder.');
  for (const [f, bytes] of site.files) {
    const target = path.join(out, f);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  fs.writeFileSync(path.join(out, '.nojekyll'), '');
  return out;
}

/* ---------------------------------------------------------------------------------------- identity checks */

const RELAY = /^(?:\d+\+)?([a-z0-9][a-z0-9-]{0,38})@users\.noreply\.github\.com$/i;   // <id>+<account name>@... or <account name>@...
const SEP = '\u001f', END = '\u001e';

/** An address with everything but its first character and its domain hidden, for messages. */
function masked(address) {
  const at = address.lastIndexOf('@');
  return address.slice(0, 1) + '***' + (at > 0 ? address.slice(at) : '');
}
/** Why a name + email pair must not go public, or null when it is fine. */
function identityProblem(name, email) {
  const m = RELAY.exec(email);
  const shown = masked(email);
  if (!m) return 'the email address ' + shown + ' is not a GitHub private relay address';
  if (name.toLowerCase() !== m[1].toLowerCase()) return 'the name "' + name.slice(0, 1) + '***" is not the account name of the relay address (' + m[1] + ')';
  return null;
}
/** Problems in the author and committer identities of the commits in a rev range (an array of git rev arguments). */
function identityProblems(revArgs) {
  const out = new Set();
  const lines = gitOk(['log', '--format=%an' + SEP + '%ae' + SEP + '%cn' + SEP + '%ce'].concat(revArgs)) || '';
  for (const line of lines.split(/\r?\n/).filter(Boolean)) {
    const p = line.split(SEP);
    for (const pair of [[p[0], p[1]], [p[2], p[3]]]) { const why = identityProblem(pair[0] || '', pair[1] || ''); if (why) out.add(why); }
  }
  // Commit messages are public too: an address in a trailer (Signed-off-by, Co-authored-by) counts, unless it is a
  // relay or a no-reply address.
  const messages = gitOk(['log', '--format=%B' + END].concat(revArgs)) || '';
  for (const address of messages.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []) {
    if (!RELAY.test(address) && !/^(?:no-?reply)@/i.test(address)) out.add('a commit message contains the address ' + masked(address));
  }
  return [...out];
}
function identityStop(where, problems, extra) {
  stop(where + ' would go public with an identity that should stay private:\n  - ' + problems.join('\n  - ') +
    '\n  Set the relay identity for this repository (git config user.name "<name>" and git config user.email "<id>+<name>@users.noreply.github.com"), redo those commits, and publish again.' +
    (extra || '') + '\n  To publish anyway, add --allow-email.');
}

function siteAddress() {
  const url = gitOk(['remote', 'get-url', 'origin']) || '';
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url);
  return m ? 'https://' + m[1].toLowerCase() + '.github.io/' + m[2] + '/' : null;
}

/* ---------------------------------------------------------------------------------------- main */

const USAGE = 'Options: --list, --out DIR, --no-push, --allow-email, --allow-timezone.';

function parseArgs(args) {
  const o = { list: false, out: null, push: true, allowIdentity: false, allowZone: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--list') o.list = true;
    else if (a === '--no-push') o.push = false;
    else if (a === '--allow-email') o.allowIdentity = true;
    else if (a === '--allow-timezone') o.allowZone = true;
    else if (a === '--out' || a.startsWith('--out=')) {
      const v = a === '--out' ? args[++i] : a.slice('--out='.length);
      if (!v || v.startsWith('--')) stop('--out needs a folder name. ' + USAGE);
      o.out = v;
    } else stop('unknown option "' + a + '". Nothing was done. ' + USAGE);
  }
  return o;
}

function main(args) {
  const opt = parseArgs(args);                                            // an unknown or mistyped option stops here
  const ref = 'HEAD';

  if (opt.list) { siteFiles(ref).concat('.nojekyll').forEach((f) => console.log(f)); return; }

  const site = buildSite(ref);
  const count = site.files.size + 1;                                      // with .nojekyll
  const dirty = git(['status', '--porcelain']).trim();
  if (opt.out) {
    if (dirty) console.log('Note: uncommitted changes are NOT included; the site is built from the last commit.');
    const out = writeOut(site, opt.out);
    console.log('Wrote ' + count + ' files to ' + out + '  (version ' + site.id + ')');
    return;
  }

  if (dirty) stop('there are uncommitted changes. Commit them first: the site is built from the last commit.\n' + dirty.split(/\r?\n/).slice(0, 10).join('\n'));
  if (gitOk(['rev-parse', '--abbrev-ref', 'HEAD']) !== MAIN) stop('publish from the ' + MAIN + ' branch.');

  const pushEnv = Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
  if (opt.push) gitOk(['fetch', '--quiet', 'origin'], { env: pushEnv });   // fine if there is nothing to fetch yet
  const onlineMain = gitOk(['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + MAIN]);
  const onlinePages = gitOk(['rev-parse', '-q', '--verify', 'refs/remotes/origin/' + BRANCH]);

  // Identity first, before anything is built: the last commit (the publish commit copies it) and every commit on
  // main that is not online yet.
  const who = git(['log', '-1', '--format=%an' + SEP + '%ae', ref]).trim().split(SEP);
  if (!opt.allowIdentity) {
    const problems = identityProblems(['-1', ref]).concat(identityProblems([onlineMain ? onlineMain + '..' + MAIN : MAIN]));
    if (problems.length) identityStop('Commits on ' + MAIN, [...new Set(problems)]);
  }
  // The time zone as well: a commit made in local time shows the offset of the place it was made in. Commits here are
  // made in UTC (TZ=UTC git commit ...); anything else stops the publish before a thing is built or pushed.
  const zones = (gitOk(['log', '--format=%ad%n%cd', '--date=format:%z', onlineMain ? onlineMain + '..' + MAIN : MAIN]) || '').split(/\r?\n/).filter((z) => z && z !== '+0000');
  if (zones.length && !opt.allowZone) {
    stop('commits on ' + MAIN + ' that are not online yet carry the time zone ' + [...new Set(zones)].join(', ') + ', which would show in the public history.\n' +
      '  Make them again in UTC, for example:  TZ=UTC git rebase ' + (onlineMain ? 'origin/' + MAIN : '--root') + ' --exec "git commit --amend --no-edit --reset-author"\n' +
      '  and commit with TZ=UTC from now on. To publish anyway, add --allow-timezone.');
  }

  // What the new publish commit follows: the newer of the local and the fetched gh-pages.
  const local = gitOk(['rev-parse', '-q', '--verify', 'refs/heads/' + BRANCH]);
  let parent = local || onlinePages;
  if (local && onlinePages && local !== onlinePages) {
    const isAncestor = (a, b) => { try { git(['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' }); return true; } catch (e) { return false; } };
    if (isAncestor(onlinePages, local)) parent = local;
    else if (isAncestor(local, onlinePages)) parent = onlinePages;
    else stop('the local and the online ' + BRANCH + ' branches have gone separate ways. Delete the local one (git branch -D ' + BRANCH + ') and publish again.');
  }
  // Publish commits made earlier on this computer and not online yet must be clean too.
  if (!opt.allowIdentity && local) {
    const problems = identityProblems([onlinePages ? onlinePages + '..' + local : local]);
    if (problems.length) identityStop('Earlier publish commits on the local ' + BRANCH + ' branch', problems, '\n  The simplest fix: git branch -D ' + BRANCH + ' , then publish again.');
  }

  const tree = buildTree(ref, site);
  const head = git(['rev-parse', '--short', ref]).trim();
  let commit = parent;
  if (parent && gitOk(['rev-parse', parent + '^{tree}']) === tree) {
    console.log('The site already matches ' + head + ' (' + count + ' files, version ' + site.id + '). No new publish commit.');
  } else {
    const subject = git(['log', '-1', '--format=%s', ref]).trim();
    const stamp = Math.floor(Date.now() / 1000) + ' +0000';               // UTC: the commit does not carry the local time zone
    const env = Object.assign({}, process.env, {
      GIT_AUTHOR_NAME: who[0], GIT_AUTHOR_EMAIL: who[1], GIT_COMMITTER_NAME: who[0], GIT_COMMITTER_EMAIL: who[1],
      GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp,
    });
    const message = 'Publish ' + head + ': ' + subject + '\n\nBuilt by tools/publish.js from ' + MAIN + ' (version ' + site.id + '). Only the files the app needs are here.\n';
    commit = git(['commit-tree', tree].concat(parent ? ['-p', parent] : [], ['-m', message]), { env }).trim();
    console.log('Built the site from ' + head + ': ' + count + ' files, version ' + site.id + ' -> ' + BRANCH + ' ' + commit.slice(0, 7));
  }
  if (gitOk(['rev-parse', '-q', '--verify', 'refs/heads/' + BRANCH]) !== commit) git(['update-ref', 'refs/heads/' + BRANCH, commit]);

  if (!opt.push) { console.log('Not pushed (--no-push).'); return; }

  try {
    // main first, so it becomes the default branch; never any tags (they are not checked here)
    git(['push', '--no-follow-tags', '-u', 'origin', MAIN], { env: pushEnv, stdio: 'inherit' });
    git(['push', '--no-follow-tags', '-u', 'origin', BRANCH], { env: pushEnv, stdio: 'inherit' });
  } catch (e) {
    stop('git push did not succeed (see the message above). If it is a sign-in problem, run "git push origin ' + MAIN + ' ' + BRANCH + '" yourself once so Git can ask you to sign in.');
  }
  const site2 = siteAddress();
  console.log('Pushed. ' + (site2 ? 'The site updates within a minute or two: ' + site2 + '\nCheck it:  node tools/check-live.js --wait 300' : ''));
}

module.exports = {
  siteFiles: siteFiles, pageFiles: pageFiles, buildSite: buildSite, stampSite: stampSite, readBuild: readBuild,
  siteAddress: siteAddress, identityProblem: identityProblem, Stop: Stop,
};

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) {
    if (e instanceof Stop) { console.error('publish: ' + e.message); process.exit(1); }
    throw e;
  }
}
