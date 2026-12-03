#!/usr/bin/env node
/*
 * tools/test-store.js — tests for js/store.js (window.CaliStore). No framework, no network, no real timers.
 *
 * Run:   node tools/test-store.js            every test
 *        node tools/test-store.js "09"       only tests whose name contains "09"
 * Output: one line per check ("ok   <test> :: <check>" or "FAIL ..."), then a summary. Exit code 1 on any failure.
 *
 * The harness (all in this file)
 *   Clock        a virtual clock. Every device's hooks.now / setTimeout / clearTimeout and the server's latency run on it,
 *                so tests take milliseconds and the order of events is exact. advance(ms) fires due timers in order;
 *                drive(promise) fires timers until the promise settles.
 *   FakeStorage  a localStorage stand-in. failSet makes setItem throw, failAll makes every call throw. It records
 *                every key touched and whether anything enumerated or cleared it.
 *   FakeGitHub   the Contents API in memory: files (path -> { content (base64), sha }), a new sha on every write,
 *                409 for a PUT whose sha is missing or wrong, folder listings, GET /repos/{o}/{r} and
 *                /branches/{b}. Switches: latency, offline (per device: fetch rejects), failStatus (every answer),
 *                tokens (anything else answers 401), readOnly (PUT answers 403), bigLimit (bigger files come back
 *                with an empty "content", like GitHub over 1 MB), forcePut (statuses for the next PUTs), hooks (functions
 *                run when a request arrives, before it is answered: they can change files to cause a 409). It logs every
 *                request and flags two PUTs from one device overlapping (on one path, or at all).
 *   makeDevice   loads store.js into its own vm context with a stubbed window / document / navigator and its own
 *                storage. "Reloading the page" = a new device on the same FakeStorage. With { old: true } the device
 *                runs the store of the version that was online before plans and settings were merged per field
 *                (tools/fixtures/store-published-537b06d5.js, a byte-for-byte copy of js/store.js at commit d333199,
 *                published on 3 Dec 2026 as version 537b06d5), so tests can put an old device next to a new one.
 *                Every device also loads js/library.js and js/logic.js (dev.Lib, dev.L): plan edits in the tests are
 *                the app's own (CaliLogic.setFirstDay, swapExercise, ...), on the real default programmes.
 *   bootApp      a device started the way CaliApp.boot() starts the store: init(), then the default programmes are
 *                filled in with save('plans', { stamp: false }), then (unless connect is false) configure().
 */
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const script = (...parts) => new vm.Script(fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8'), { filename: parts[parts.length - 1] });
const SCRIPT = script('js', 'store.js');
const OLD_SCRIPT = script('tools', 'fixtures', 'store-published-537b06d5.js');
const LIB_SCRIPT = script('js', 'library.js');
const LOGIC_SCRIPT = script('js', 'logic.js');
const DAY = 86400000;
const START = new Date(2026, 5, 15, 12, 0, 0).getTime();     // local noon, 15 June 2026
const DIR = 'data/cali/';
const CFG = { token: 'tok-good', owner: 'me', repo: 'vault', branch: 'main' };
const RAW = 'application/vnd.github.raw+json';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 4; i++) await tick(); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const copy = (v) => JSON.parse(JSON.stringify(v));
// The same content whatever the order of the keys (two devices may list the same goals in a different order).
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
  ? Object.keys(v).sort().reduce((o, k) => { o[k] = sorted(v[k]); return o; }, {}) : v);
const alike = (a, b) => JSON.stringify(sorted(copy(a))) === JSON.stringify(sorted(copy(b)));

class Clock {
  constructor(start) { this.t = start; this.timers = []; this.seq = 0; }
  now() { return this.t; }
  setTimeout(fn, ms) { const id = ++this.seq; this.timers.push({ id, at: this.t + Math.max(0, Number(ms) || 0), fn }); return id; }
  clearTimeout(id) { this.timers = this.timers.filter((t) => t.id !== id); }
  next() {
    let best = null;
    for (const t of this.timers) if (!best || t.at < best.at || (t.at === best.at && t.id < best.id)) best = t;
    return best;
  }
  fire(t) { this.clearTimeout(t.id); this.t = Math.max(this.t, t.at); t.fn(); }
  async advance(ms) {
    const end = this.t + ms;
    for (;;) {
      await settle();
      const t = this.next();
      if (!t || t.at > end) break;
      this.fire(t);
    }
    this.t = end;
    await settle();
  }
  async drive(promise, limitMs) {
    let state = null;
    promise.then((v) => { state = { v }; }, (e) => { state = { e }; });
    const end = this.t + (limitMs || 3600000);
    for (;;) {
      await settle();
      if (state) break;
      const t = this.next();
      if (!t || t.at > end) throw new Error('drive: the promise did not settle');
      this.fire(t);
    }
    if (state.e) throw state.e;
    return state.v;
  }
}

class FakeStorage {
  constructor(initial) {
    this.map = new Map(Object.entries(initial || {}));
    this.failSet = false; this.failAll = false;
    this.touched = new Set(); this.enumerated = false; this.cleared = false;
  }
  getItem(k) { this.touched.add(k); if (this.failAll) throw new Error('SecurityError'); return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    this.touched.add(k);
    if (this.failAll || this.failSet) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; }
    this.map.set(k, String(v));
  }
  removeItem(k) { this.touched.add(k); if (this.failAll) throw new Error('SecurityError'); this.map.delete(k); }
  key(i) { this.enumerated = true; return Array.from(this.map.keys())[i] || null; }
  get length() { this.enumerated = true; return this.map.size; }
  clear() { this.cleared = true; this.map.clear(); }
}

class FakeGitHub {
  constructor(clock) {
    this.clock = clock;
    this.files = new Map();
    this.shaSeq = 0;
    this.latency = 0;
    this.offline = new Set();
    this.failStatus = 0;
    this.respHeaders = {};
    this.tokens = new Set(['tok-good']);
    this.repo = 'me/vault';
    this.branches = new Set(['main']);
    this.readOnly = false;
    this.isPublic = false;      // true: the repository answers "private": false, like a public one on GitHub
    this.forcePut = [];         // statuses to answer the next PUTs with (e.g. [422]) before behaving normally
    this.bigLimit = Infinity;
    this.log = [];
    this.commits = [];
    this.hooks = [];
    this.active = new Map();
    this.overlapSamePath = false;
    this.overlapAny = false;
  }
  sha() { return 'sha' + String(++this.shaSeq).padStart(6, '0'); }
  write(p, text) { this.files.set(p, { content: Buffer.from(text, 'utf8').toString('base64'), sha: this.sha() }); }
  text(p) { const f = this.files.get(p); return f ? Buffer.from(f.content, 'base64').toString('utf8') : null; }
  json(p) { const t = this.text(p); return t === null ? null : JSON.parse(t); }
  // Add a record to an array file as some other writer would (replacing a record with the same id).
  addRecord(p, rec) {
    const arr = this.json(p) || [];
    const i = arr.findIndex((r) => r.id === rec.id);
    if (i >= 0) arr[i] = rec; else arr.push(rec);
    this.write(p, '[\n' + arr.map((r) => JSON.stringify(r)).join(',\n') + '\n]');
  }
  reset() { this.log.length = 0; }
  count(method, part, dev) {
    return this.log.filter((r) => (!method || r.method === method) && (!part || r.path.indexOf(part) >= 0) && (!dev || r.dev === dev)).length;
  }
  trace(dev, part) { return this.log.filter((r) => r.dev === dev && (!part || r.path.indexOf(part) >= 0)).map((r) => r.method + ' ' + r.status); }
  fetchFor(dev) { return (url, init) => this.handle(dev, url, init || {}); }
  bump(key, by) { this.active.set(key, (this.active.get(key) || 0) + by); return this.active.get(key); }
  async handle(dev, url, init) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const headers = init.headers || {};
    const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(u.pathname);
    const rest = m && m[3] ? decodeURIComponent(m[3]) : '';
    const req = { dev, method, path: rest, status: 0, accept: headers.Accept, auth: headers.Authorization, version: headers['X-GitHub-Api-Version'],
      cache: init.cache, ref: u.searchParams.get('ref'), keepalive: init.keepalive === true, body: init.body };
    this.log.push(req);
    for (const h of this.hooks.slice()) h(req, this);
    if (method === 'PUT') {
      if (this.bump(dev + ' ' + rest, 1) > 1) this.overlapSamePath = true;
      if (this.bump(dev, 1) > 1) this.overlapAny = true;
    }
    try {
      if (this.latency > 0) await new Promise((resolve) => this.clock.setTimeout(resolve, this.latency));
      if (this.offline.has(dev)) { req.status = -1; throw new TypeError('Failed to fetch'); }
      const out = this.respond(dev, m, rest, method, headers, init, u);
      req.status = out[0];
      const hdr = this.respHeaders;
      return {
        status: out[0], ok: out[0] >= 200 && out[0] < 300,
        headers: { get: (k) => (Object.prototype.hasOwnProperty.call(hdr, k.toLowerCase()) ? hdr[k.toLowerCase()] : null) },
        json: async () => { if (out[2] !== undefined) throw new SyntaxError('Unexpected token'); return copy(out[1]); },
        text: async () => (out[2] !== undefined ? out[2] : JSON.stringify(out[1]))
      };
    } finally {
      if (method === 'PUT') { this.bump(dev + ' ' + rest, -1); this.bump(dev, -1); }
    }
  }
  respond(dev, m, rest, method, headers, init, u) {
    const token = String(headers.Authorization || '').replace(/^Bearer /, '');
    if (this.failStatus) return [this.failStatus, { message: 'forced ' + this.failStatus }];
    if (!this.tokens.has(token)) return [401, { message: 'Bad credentials' }];
    if (!m || m[1] + '/' + m[2] !== this.repo) return [404, { message: 'Not Found' }];
    if (rest === '') {
      const info = { full_name: this.repo, private: !this.isPublic, default_branch: 'main', permissions: { pull: true, push: true } };
      if (this.omitPrivate) delete info.private;          // an answer that does not say whether the repository is private
      return [200, info];
    }
    const b = /^\/branches\/(.+)$/.exec(rest);
    if (b) return this.branches.has(b[1]) ? [200, { name: b[1] }] : [404, { message: 'Branch not found' }];
    const c = /^\/contents\/(.+)$/.exec(rest);
    if (!c) return [404, { message: 'Not Found' }];
    const p = c[1];
    if (method === 'GET') {
      if (!this.branches.has(u.searchParams.get('ref'))) return [404, { message: 'No commit found for the ref' }];
      const f = this.files.get(p);
      if (f) {
        const bytes = Buffer.from(f.content, 'base64');
        if (headers.Accept === RAW) return [200, null, bytes.toString('utf8')];
        const big = bytes.length > this.bigLimit;
        return [200, { type: 'file', name: p.split('/').pop(), path: p, sha: f.sha, size: bytes.length,
          encoding: big ? 'none' : 'base64', content: big ? '' : f.content.replace(/(.{60})/g, '$1\n') + '\n' }];
      }
      const kids = Array.from(this.files.keys()).filter((k) => k.indexOf(p + '/') === 0);
      if (!kids.length) return [404, { message: 'Not Found' }];
      return [200, kids.map((k) => ({ type: 'file', name: k.slice(p.length + 1), path: k, sha: this.files.get(k).sha, size: Buffer.from(this.files.get(k).content, 'base64').length }))];
    }
    if (method === 'PUT') {
      if (this.readOnly) return [403, { message: 'Resource not accessible by personal access token' }];
      if (this.forcePut.length) return [this.forcePut.shift(), { message: 'forced' }];
      const body = JSON.parse(init.body);
      const f = this.files.get(p);
      if (!this.branches.has(body.branch)) return [404, { message: 'Branch not found' }];
      if (f ? body.sha !== f.sha : !!body.sha) return [409, { message: p + ' does not match' }];
      const sha = this.sha();
      this.files.set(p, { content: body.content, sha });
      this.commits.push({ dev, path: p, message: body.message });
      return [f ? 200 : 201, { content: { name: p.split('/').pop(), path: p, sha }, commit: { message: body.message } }];
    }
    return [405, { message: 'Method not allowed' }];
  }
}

function makeDevice(name, env, storage, opts) {
  const old = !!(opts && opts.old);
  const store = storage || new FakeStorage();
  const winL = {}, docL = {};
  const adder = (bag) => (type, fn) => { (bag[type] = bag[type] || []).push(fn); };
  const win = {
    navigator: { onLine: true }, localStorage: store, TextEncoder, TextDecoder, AbortController,
    console: { error: () => { dev.consoleErrors++; }, log: () => {}, warn: () => {} },
    addEventListener: adder(winL),
    document: { visibilityState: 'visible', addEventListener: adder(docL) }
  };
  win.window = win;
  const context = vm.createContext(win);
  (old ? OLD_SCRIPT : SCRIPT).runInContext(context);
  LIB_SCRIPT.runInContext(context);
  LOGIC_SCRIPT.runInContext(context);
  const S = win.CaliStore;
  const dev = {
    name, S, win, old, Lib: win.CaliLib, L: win.CaliLogic, storage: store, skew: 0, changes: [], syncs: [], consoleErrors: 0,
    fire: (type, ev) => { (winL[type] || []).forEach((fn) => fn(ev || { type })); },
    visibility: (state) => { win.document.visibilityState = state; (docL.visibilitychange || []).forEach((fn) => fn({ type: 'visibilitychange' })); },
    offline: (off) => {
      win.navigator.onLine = !off;
      if (off) env.server.offline.add(name); else env.server.offline.delete(name);
      dev.fire(off ? 'offline' : 'online');
    },
    ids: () => S.sessions().map((r) => r.id).sort(),
    note: (id) => { const r = S.get('sessions', id); return r ? r.note : undefined; }
  };
  Object.assign(S._hooks, {
    now: () => env.clock.now() + dev.skew,
    setTimeout: (fn, ms) => env.clock.setTimeout(fn, ms),
    clearTimeout: (id) => env.clock.clearTimeout(id),
    fetch: env.server.fetchFor(name)
  });
  S.on('change', (e) => dev.changes.push(copy(e)));
  S.on('sync', (s) => dev.syncs.push(copy(s)));
  return dev;
}
// A device that has run init() and (unless connect is false) configure().
async function boot(env, name, storage, connect, opts) {
  const d = makeDevice(name, env, storage, opts);
  await env.clock.drive(d.S.init());
  if (connect !== false) {
    const r = await env.clock.drive(d.S.configure(CFG));
    if (!r.ok) throw new Error('configure failed: ' + r.message);
  }
  return d;
}
// "Reload the page": a new context on the same storage; init() then runs its background pull. The device keeps the
// version it had unless opts says otherwise.
async function reload(env, old, online, opts) {
  const d = makeDevice(old.name, env, old.storage, opts || { old: old.old });
  if (online === false) d.win.navigator.onLine = false;
  await env.clock.drive(d.S.init());
  await env.clock.advance(0);
  return d;
}
// What CaliApp.boot() does right after init(): fill in the default programmes without claiming an edit.
function seedPlans(d) { if (d.L.ensurePlans(d.S.data.plans)) d.S.save('plans', { stamp: false }); }
// A device started the way the app starts it (see the header). opts: { old, connect }.
async function bootApp(env, name, storage, opts) {
  const d = makeDevice(name, env, storage, opts);
  await env.clock.drive(d.S.init());
  seedPlans(d);
  if (!opts || opts.connect !== false) {
    const r = await env.clock.drive(d.S.configure(CFG));
    if (!r.ok) throw new Error('configure failed: ' + r.message);
  }
  return d;
}
// The app is closed and opened again on that device; with { old: false } it comes back on the new version.
async function reopen(env, dev, opts) {
  const d = await reload(env, dev, undefined, opts);
  seedPlans(d);
  await env.clock.advance(0);
  return d;
}
// The page comes back to the front after a while: the store looks at GitHub again (and pushes what is pending).
async function wake(env, dev) {
  dev.visibility('hidden');
  await env.clock.advance(61000);
  dev.visibility('visible');
  await env.clock.advance(1000);
}
function session(S, date, extra) {
  return Object.assign({ id: S.uid('s'), date, programmeId: 'home', dayId: 'day-a', title: 'Day A', startedAt: null, finishedAt: null,
    checks: {}, items: [], note: '' }, extra || {});
}
const sessionFile = (year) => DIR + 'sessions-' + year + '.json';

let failures = 0, checks = 0, current = '';
function check(cond, label, detail) {
  checks++;
  if (cond) { console.log('ok   ' + current + ' :: ' + label); return; }
  failures++;
  console.log('FAIL ' + current + ' :: ' + label + (detail === undefined ? '' : '  -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))));
}
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

const DEFAULTS = {
  sessions: [], custom: [],
  plans: { updatedAt: 0, libVersion: 0, active: 'home', programmes: {} },
  settings: { updatedAt: 0, startedOn: null, goals: {}, pathLevels: {}, restSound: true, dismissed: {} }
};

test('01 empty start gives defaults; save then reload restores everything', async (env) => {
  const a = await boot(env, 'A', null, false);
  const S = a.S;
  check(same(S.data, DEFAULTS), 'an empty start gives the documented defaults', S.data);
  check(same(S.status(), { configured: false, online: true, pending: 0, syncing: false, authExpired: false, lastSyncAt: null, lastError: null }), 'status() of a fresh store', S.status());
  check(same(S.sessions(), []) && same(S.custom(), []) && S.get('sessions', 'nope') === undefined, 'accessors on an empty store');
  const s1 = S.upsert('sessions', session(S, '2026-06-15', { note: 'first', items: [{ slot: 'a1', exerciseId: 'pike-hold', target: null, sets: [{ value: 20, rir: 2, done: true }], pain: false, note: '', skipped: false }] }));
  S.upsert('custom', { id: S.uid('c'), name: 'Ring row', category: 'pull', unit: 'reps', perSide: false });
  S.data.plans.active = 'gym';
  S.data.plans.programmes = { home: { id: 'home', days: [] }, gym: { id: 'gym', days: [] } };
  S.save('plans');
  S.data.settings.startedOn = '2026-06-01';
  S.data.settings.goals['pull-up'] = 8;
  S.save('settings');
  const before = JSON.stringify(S.data);
  const b = await boot(env, 'A', a.storage, false);
  check(JSON.stringify(b.S.data) === before, 'a fresh context on the same storage restores everything', b.S.data);
  check(b.S.sessions().length === 1 && b.note(s1.id) === 'first' && b.S.custom().length === 1, 'the accessors see the restored records');
  check(b.S.status().pending === 4, 'the four unsynced files are still counted as pending after the reload', b.S.status());
  const old = new FakeStorage({ calilog_data_settings: JSON.stringify({ updatedAt: 5, startedOn: '2026-01-01' }) });
  const c = await boot(env, 'C', old, false);
  check(c.S.data.settings.restSound === true && same(c.S.data.settings.goals, {}) && same(c.S.data.settings.dismissed, {}) && c.S.data.settings.startedOn === '2026-01-01' && c.S.data.settings.updatedAt === 5,
    'defaults are merged into stored settings that lack newer fields', c.S.data.settings);
  const refs = [S.data, S.data.sessions, S.data.custom, S.data.plans, S.data.settings];
  await env.clock.drive(S.init());
  check(refs.every((r, i) => r === [S.data, S.data.sessions, S.data.custom, S.data.plans, S.data.settings][i]) && JSON.stringify(S.data) === before, 'init() again keeps the identity of data and its four values');
});

test('02 corrupted JSON under a calilog_data_ key', async (env) => {
  const broken = '[{"id":"s1","date":"2026-01-0';
  const st = new FakeStorage({
    calilog_data_sessions: broken, calilog_data_plans: '"oops"',
    calilog_data_settings: JSON.stringify({ updatedAt: 9, startedOn: '2026-02-02', goals: {}, pathLevels: {}, restSound: false, dismissed: {} }),
    calilog_pending: '{not json', calilog_meta: 'nope', calilog_gh: '[1,2'
  });
  let d = null, threw = null;
  try { d = await boot(env, 'A', st, false); } catch (e) { threw = e; }
  check(!threw && !!d, 'init() does not throw', threw && String(threw));
  if (!d) return;
  check(same(d.S.data.sessions, []), 'defaults for the corrupted key');
  check(same(d.S.data.plans, DEFAULTS.plans), 'defaults for a key holding the wrong type');
  check(d.S.data.settings.restSound === false && d.S.data.settings.startedOn === '2026-02-02', 'the readable keys still load');
  check(typeof d.S.status().lastError === 'string' && d.S.status().lastError.length > 10, 'status().lastError is set', d.S.status().lastError);
  check(d.S.status().pending === 0 && d.S.status().configured === false, 'unreadable pending / config entries are ignored');
  check(st.map.get('calilog_corrupt_sessions') === broken, 'the unreadable text is kept aside instead of being lost');
  d.S.upsert('sessions', session(d.S, '2026-06-15'));
  d.S.data.plans.active = 'gym';
  d.S.save('plans');
  check(d.S.status().lastError === null, 'the error clears once those keys have been saved again', d.S.status().lastError);
});

test('03 setItem throwing: keeps working in memory', async (env) => {
  const a = await boot(env, 'A');
  a.storage.failSet = true;
  let threw = null, s = null;
  try {
    s = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'kept in memory' }));
    a.S.data.settings.restSound = false;
    a.S.save('settings');
  } catch (e) { threw = e; }
  check(!threw, 'upsert() and save() do not throw', threw && String(threw));
  check(a.S.sessions().length === 1 && a.note(s.id) === 'kept in memory' && a.S.data.settings.restSound === false, 'the data stays usable in memory');
  check(/not letting CaliLog save/.test(a.S.status().lastError || ''), 'status().lastError reports the storage problem', a.S.status().lastError);
  check(a.S.status().pending === 2, 'pending files are still tracked', a.S.status());
  await env.clock.drive(a.S.flush());
  check(env.server.json(sessionFile(2026)).length === 1 && env.server.json(DIR + 'settings.json').restSound === false && a.S.status().pending === 0, 'and they still reach GitHub');
  a.storage.failSet = false;
  a.S.save('sessions');
  check(a.S.status().lastError === null, 'the error clears once storage works again', a.S.status().lastError);
  check(JSON.parse(a.storage.map.get('calilog_data_sessions')).length === 1 && JSON.parse(a.storage.map.get('calilog_data_settings')).restSound === false, 'and everything that failed is written then');
  const dead = new FakeStorage();
  dead.failAll = true;
  let b = null;
  try { b = await boot(env, 'B', dead, false); b.S.upsert('sessions', session(b.S, '2026-06-16')); b.S.remove('sessions', b.S.sessions()[0].id); b.S.exportAll(); } catch (e) { threw = e; }
  check(!threw && b && typeof b.S.status().lastError === 'string', 'a localStorage that throws on every call does not crash the store', threw && String(threw));
});

test('04 debounce: ten quick saves give one PUT per affected file', async (env) => {
  const a = await boot(env, 'A');
  env.server.reset();
  const s = a.S.upsert('sessions', session(a.S, '2026-06-15'));
  for (let i = 1; i <= 10; i++) {
    s.note = 'edit ' + i;
    a.S.save('sessions');
    a.S.data.settings.goals.dip = i;
    a.S.save('settings');
  }
  await env.clock.advance(3999);
  check(env.server.log.length === 0 && a.S.status().pending === 2, 'nothing is sent during the quiet period', env.server.trace('A'));
  await env.clock.advance(1);
  check(env.server.count('PUT', 'sessions-2026.json') === 1 && env.server.count('PUT', 'settings.json') === 1 && env.server.count('PUT') === 2, 'exactly one PUT per affected file', env.server.trace('A'));
  check(env.server.json(sessionFile(2026))[0].note === 'edit 10' && env.server.json(DIR + 'settings.json').goals.dip === 10, 'the PUTs carry the final state');
  check(a.S.status().pending === 0 && a.S.status().lastSyncAt === env.clock.now(), 'nothing is pending afterwards and lastSyncAt is set', a.S.status());
  check(env.server.text(sessionFile(2026)) === '[\n' + JSON.stringify(a.S.get('sessions', s.id)) + '\n]', 'array files hold one JSON record per line between bracket lines', env.server.text(sessionFile(2026)));
  check(env.server.text(DIR + 'settings.json') === JSON.stringify(a.S.data.settings, null, 1), 'object files are JSON.stringify(obj, null, 1)');
  const put = env.server.log.find((r) => r.method === 'PUT');
  check(put.auth === 'Bearer tok-good' && put.accept === 'application/vnd.github+json' && put.version === '2022-11-28' && put.cache === 'no-store' && put.ref === 'main', 'requests carry the documented headers and options', put);
  const body = JSON.parse(put.body);
  check(body.message === 'CaliLog: update sessions-2026.json' && body.branch === 'main' && typeof body.content === 'string' && !('sha' in body), 'the first PUT body has message, content and branch (no sha for a new file)', Object.keys(body));
  env.server.reset();
  s.note = 'right away';
  a.S.save('sessions', { now: true });
  await env.clock.advance(0);
  check(env.server.json(sessionFile(2026))[0].note === 'right away' && JSON.parse(env.server.log[0].body).sha !== undefined, '{ now: true } pushes without waiting, with the sha of the existing file');
  env.server.reset();
  for (let i = 0; i < 40; i++) { s.note = 'steady ' + i; a.S.save('sessions'); await env.clock.advance(3000); }
  check(env.server.count('PUT') >= 3 && env.server.count('PUT') <= 5, 'saves that never pause for 4 s are still pushed about every 30 s', env.server.count('PUT'));
  env.server.reset();
  a.S.save('sessions');
  a.S.save('settings');
  await env.clock.advance(10000);
  check(env.server.log.length === 0 && a.S.status().pending === 0, 'a save that changed nothing sends nothing');
});

test('05 a save during an in-flight push is followed by a second PUT; PUTs never overlap', async (env) => {
  const a = await boot(env, 'A');
  const s = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'v0' }));
  await env.clock.drive(a.S.flush());            // GitHub now knows the file, so the next push is a single PUT
  env.server.reset();
  env.server.latency = 100;
  s.note = 'v1';
  a.S.save('sessions');
  await env.clock.advance(4000);
  check(env.server.count('PUT') === 1 && a.S.status().syncing === true, 'the first PUT is in flight', env.server.trace('A'));
  await env.clock.advance(50);
  s.note = 'v2';
  a.S.save('sessions');
  await env.clock.advance(50);
  check(env.server.json(sessionFile(2026))[0].note === 'v1' && a.S.status().pending === 1, 'the first PUT lands with the older state and the file stays pending');
  await env.clock.advance(10000);
  check(env.server.count('PUT', 'sessions-2026.json') === 2, 'a second PUT follows', env.server.trace('A'));
  check(env.server.json(sessionFile(2026))[0].note === 'v2' && a.S.status().pending === 0 && a.S.status().syncing === false, 'and it carries the newer state');
  check(!env.server.overlapSamePath, 'no two PUTs to one path overlapped');
  for (let i = 0; i < 30; i++) {
    s.note = 'burst ' + i;
    a.S.save('sessions');
    a.S.data.settings.goals.dip = i;
    a.S.save('settings', { now: i % 3 === 0 });
    if (i % 5 === 0) a.S.upsert('sessions', session(a.S, '2025-12-' + (10 + i), { note: 'other year ' + i }));
    await env.clock.advance(37);
  }
  await env.clock.advance(20000);
  check(env.server.json(sessionFile(2026))[0].note === 'burst 29' && env.server.json(DIR + 'settings.json').goals.dip === 29 && env.server.json(sessionFile(2025)).length === 6 && a.S.status().pending === 0,
    'after a burst of saves across three files GitHub holds the final state');
  check(!env.server.overlapSamePath && !env.server.overlapAny, 'and no two PUTs from the device ever overlapped (not even on different files)');
  check(env.server.log.every((r) => r.status !== 409), 'without a single conflict', env.server.trace('A'));
});

test('06 two devices add different sessions offline, both sync: both have both', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  a.offline(true);
  b.offline(true);
  const sa = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'from A' }));
  await env.clock.advance(1000);
  const sb = b.S.upsert('sessions', session(b.S, '2026-06-16', { note: 'from B' }));
  await env.clock.advance(60000);
  check(env.server.files.size === 0 && env.server.count('PUT') === 0, 'nothing reaches GitHub while both are offline');
  check(a.S.status().pending === 1 && a.S.status().online === false && b.S.status().pending === 1, 'each device has one pending file');
  a.offline(false);
  await env.clock.advance(100);
  b.offline(false);
  await env.clock.advance(100);
  await env.clock.drive(a.S.pull());
  const both = [sa.id, sb.id].sort();
  check(same(a.ids(), both), 'A has both sessions', a.ids());
  check(same(b.ids(), both), 'B has both sessions', b.ids());
  check(same(env.server.json(sessionFile(2026)).map((r) => r.id).sort(), both), 'GitHub has both sessions');
  check(a.note(sb.id) === 'from B' && b.note(sa.id) === 'from A' && a.S.status().pending === 0 && b.S.status().pending === 0, 'with their contents, and nothing left pending');
  const c = await reload(env, a);
  check(same(c.ids(), both), 'and the merge result survives a reload', c.ids());
});

test('07 two devices edit the same session: the later updatedAt wins on both', async (env) => {
  const a = await boot(env, 'A');
  const s = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'base' }));
  await env.clock.drive(a.S.flush());
  const b = await boot(env, 'B');
  check(b.note(s.id) === 'base', 'B starts with the session');
  const round = async (label, firstToSync) => {
    a.offline(true);
    b.offline(true);
    await env.clock.advance(1000);
    const onA = a.S.get('sessions', s.id);
    onA.note = label + ': A earlier';
    a.S.save('sessions');                       // mutate + save(key): the store stamps the changed record
    await env.clock.advance(1000);
    const onB = b.S.get('sessions', s.id);
    onB.note = label + ': B later';
    b.S.upsert('sessions', onB);
    check(onB.updatedAt > onA.updatedAt && onA.updatedAt === env.clock.now() - 1000, label + ': both edits are stamped, B later');
    const order = firstToSync === 'A' ? [a, b] : [b, a];
    order[0].offline(false);
    await env.clock.advance(100);
    order[1].offline(false);
    await env.clock.advance(100);
    await env.clock.drive(a.S.pull());
    await env.clock.drive(b.S.pull());
    check(a.note(s.id) === label + ': B later' && b.note(s.id) === label + ': B later', label + ': the later edit wins on both devices', [a.note(s.id), b.note(s.id)]);
    check(env.server.json(sessionFile(2026))[0].note === label + ': B later', label + ': and on GitHub');
    check(a.S.get('sessions', s.id) === onA, label + ': the record object on A kept its identity through the merge');
  };
  await round('earlier writer syncs first', 'A');
  await round('later writer syncs first', 'B');
  check(a.S.status().pending === 0 && b.S.status().pending === 0 && a.S.sessions().length === 1, 'nothing pending and no duplicate');
});

// Let every device pull and push until they have all seen each other's changes.
async function converge(env, devs) {
  for (let round = 0; round < 2; round++) {
    for (const d of devs) { await env.clock.drive(d.S.pull()); await env.clock.drive(d.S.flush()); }
  }
}
const rawSession = (id, date, extra) => Object.assign({ id, date, programmeId: null, dayId: null, title: 'Extra session', startedAt: null, finishedAt: null,
  checks: {}, items: [], note: '', updatedAt: START }, extra || {});

test('08 delete versus edit: the later updatedAt wins and a stale copy never resurrects a delete', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  const make = async (note) => {
    const s = a.S.upsert('sessions', session(a.S, '2026-06-15', { note }));
    await env.clock.drive(a.S.flush());
    await env.clock.drive(b.S.pull());
    return s;
  };
  const s1 = await make('one'), s2 = await make('two'), s3 = await make('three');
  const stale = copy(s1);
  check(b.ids().length === 3, 'B has all three sessions to begin with');
  a.offline(true);
  b.offline(true);
  await env.clock.advance(1000);
  b.S.get('sessions', s1.id).note = 'B edit, older than the delete';
  b.S.save('sessions');
  await env.clock.advance(1000);
  a.S.remove('sessions', s1.id);
  a.S.remove('sessions', s2.id);
  await env.clock.advance(1000);
  b.S.get('sessions', s2.id).note = 'B edit, newer than the delete';
  b.S.save('sessions');
  check(a.S.get('sessions', s1.id) === undefined && a.ids().length === 1, 'a removed session is gone from the accessors');
  const tomb = a.S.data.sessions.find((r) => r.id === s1.id);
  check(tomb && tomb.deleted === true && tomb.date === '2026-06-15' && typeof tomb.updatedAt === 'number' && Object.keys(tomb).length === 4, 'and is kept as a tombstone with id, deleted, updatedAt and date', tomb);
  a.offline(false);
  await env.clock.advance(100);
  b.offline(false);
  await env.clock.advance(100);
  await converge(env, [a, b]);
  check(a.S.get('sessions', s1.id) === undefined && b.S.get('sessions', s1.id) === undefined, 'delete on A plus an older edit on B: stays deleted on both');
  check(a.note(s2.id) === 'B edit, newer than the delete' && b.note(s2.id) === 'B edit, newer than the delete', 'delete on A plus a newer edit on B: the edit wins on both', [a.note(s2.id), b.note(s2.id)]);
  check(a.note(s3.id) === 'three' && b.note(s3.id) === 'three' && same(a.ids(), b.ids()), 'an untouched session is unaffected');
  const file = env.server.json(sessionFile(2026));
  const t1 = file.find((r) => r.id === s1.id), r2 = file.find((r) => r.id === s2.id);
  check(t1 && t1.deleted === true && r2 && !r2.deleted && r2.note === 'B edit, newer than the delete', 'GitHub agrees: s1 is a tombstone, s2 is live with the edit');
  env.server.addRecord(sessionFile(2026), stale);          // a stale writer puts the old live copy back on GitHub
  await converge(env, [a, b]);
  check(a.S.get('sessions', s1.id) === undefined && b.S.get('sessions', s1.id) === undefined, 'a stale live copy on GitHub does not bring the session back');
  check(env.server.json(sessionFile(2026)).find((r) => r.id === s1.id).deleted === true, 'and the tombstone is written over it again');
  const c = await boot(env, 'C');
  check(c.S.get('sessions', s1.id) === undefined && c.ids().length === 2, 'a device joining later does not see the deleted session either', c.ids());
});

test('09 a stale sha triggers GET, merge and a successful retry within 3 attempts', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  const s1 = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'from A 1' }));
  await env.clock.drive(a.S.flush());
  await env.clock.drive(b.S.pull());
  const s2 = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'from A 2' }));
  await env.clock.drive(a.S.flush());                      // GitHub moves on; B still holds the old sha
  env.server.reset();
  const s3 = b.S.upsert('sessions', session(b.S, '2026-06-17', { note: 'from B' }));
  await env.clock.drive(b.S.flush());
  check(same(env.server.trace('B', 'sessions-2026'), ['PUT 409', 'GET 200', 'PUT 200']), 'one stale PUT, then GET, then a successful PUT', env.server.trace('B', 'sessions-2026'));
  check(same(env.server.json(sessionFile(2026)).map((r) => r.id).sort(), [s1.id, s2.id, s3.id].sort()), 'GitHub holds the merge of both devices');
  check(b.ids().length === 3 && b.note(s2.id) === 'from A 2' && b.S.status().pending === 0, 'B merged A\'s session and has nothing pending');

  let n = 0;
  const meddler = (req, srv) => {
    if (req.method === 'PUT' && req.dev === 'B' && n < 2) { n++; srv.addRecord(sessionFile(2026), rawSession('other' + n, '2026-06-20', { updatedAt: env.clock.now() })); }
  };
  env.server.hooks.push(meddler);
  env.server.reset();
  b.S.upsert('sessions', session(b.S, '2026-06-18', { note: 'second' }));
  await env.clock.drive(b.S.flush());
  const t = env.server.trace('B', 'sessions-2026');
  check(same(t, ['PUT 409', 'GET 200', 'PUT 409', 'GET 200', 'PUT 200']), 'two conflicts in a row are still resolved', t);
  check(env.server.json(sessionFile(2026)).length === 6 && b.ids().length === 6 && b.S.status().pending === 0, 'with nothing lost on either side', b.ids());

  env.server.hooks.length = 0;
  env.server.hooks.push((req, srv) => {
    if (req.method === 'PUT' && req.dev === 'B') srv.addRecord(sessionFile(2026), rawSession('storm' + env.server.count('PUT'), '2026-06-21', { updatedAt: env.clock.now() }));
  });
  env.server.reset();
  b.S.upsert('sessions', session(b.S, '2026-06-19', { note: 'never wins' }));
  await env.clock.drive(b.S.flush());
  const puts = env.server.count('PUT', 'sessions-2026', 'B');
  check(puts >= 2 && puts <= 3, 'a file that keeps changing is tried 3 times at most (the first PUT and two retries), not for ever', puts);
  check(b.S.status().pending === 1 && typeof b.S.status().lastError === 'string' && b.S.status().authExpired === false, 'the file stays pending with an error message', b.S.status());
  env.server.hooks.length = 0;
  await env.clock.advance(b.S._hooks.retryMs + 1000);
  check(b.S.status().pending === 0 && b.S.status().lastError === null && env.server.json(sessionFile(2026)).some((r) => r.note === 'never wins'), 'and goes through on the slower retry once the conflicts stop', b.S.status());

  env.server.forcePut.push(422);
  env.server.reset();
  b.S.upsert('sessions', session(b.S, '2026-06-22', { note: 'after 422' }));
  await env.clock.drive(b.S.flush());
  check(same(env.server.trace('B', 'sessions-2026'), ['PUT 422', 'GET 200', 'PUT 200']), 'a 422 is treated like a 409', env.server.trace('B', 'sessions-2026'));
});

test('10 sessions land in the file for their year; moving a session to another year moves it', async (env) => {
  const a = await boot(env, 'A');
  const dec = a.S.upsert('sessions', session(a.S, '2025-12-31', { note: 'Dec' }));
  const jan = a.S.upsert('sessions', session(a.S, '2026-01-01', { note: 'Jan' }));
  await env.clock.drive(a.S.flush());
  check(same(env.server.json(sessionFile(2025)).map((r) => r.id), [dec.id]) && same(env.server.json(sessionFile(2026)).map((r) => r.id), [jan.id]), 'two years give two files, one session each');
  check(Array.from(env.server.files.keys()).filter((k) => /sessions-/.test(k)).length === 2, 'and no other session files');
  env.server.reset();
  jan.date = '2025-12-30';
  a.S.save('sessions');
  await env.clock.drive(a.S.flush());
  check(same(env.server.json(sessionFile(2026)), []), 'after the date moves to 2025 the 2026 file holds no session');
  check(same(env.server.json(sessionFile(2025)).map((r) => r.id).sort(), [dec.id, jan.id].sort()), 'and the 2025 file holds both');
  check(env.server.count('PUT') === 2 && a.S.status().pending === 0, 'both files were rewritten, once each', env.server.trace('A'));
  check(same(a.S.sessions().map((r) => r.id), [jan.id, dec.id]), 'sessions() is sorted by date, oldest first');
  const b = await boot(env, 'B');
  check(b.ids().length === 2 && b.S.get('sessions', jan.id).date === '2025-12-30', 'another device sees the moved session once, with its new date', b.ids());
  env.server.addRecord(sessionFile(2026), Object.assign(copy(jan), { date: '2026-01-01', updatedAt: jan.updatedAt - 5000, note: 'Jan (old copy)' }));
  await converge(env, [a, b]);
  check(a.ids().length === 2 && a.note(jan.id) === 'Jan' && a.S.get('sessions', jan.id).date === '2025-12-30', 'an old copy left in the 2026 file does not duplicate or revert it');
  check(same(env.server.json(sessionFile(2026)), []), 'and the next push clears it from the 2026 file');
  a.S.remove('sessions', dec.id);
  await env.clock.drive(a.S.flush());
  const tomb = env.server.json(sessionFile(2025)).find((r) => r.id === dec.id);
  check(tomb && tomb.deleted === true && tomb.date === '2025-12-31', 'a tombstone is written to the year file of its session');
  check(same(env.server.json(sessionFile(2026)), []), 'and does not touch the other year');
});

test('11 a 401 or 403: authExpired, pending kept, silence until configure() succeeds', async (env) => {
  const a = await boot(env, 'A');
  a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'one' }));
  await env.clock.drive(a.S.flush());
  env.server.tokens.delete('tok-good');
  const s2 = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'two' }));
  await env.clock.advance(4000);
  const st = a.S.status();
  check(st.authExpired === true && st.pending === 1 && st.configured === true && /token/.test(st.lastError || ''), 'a 401 sets authExpired, keeps the file pending and explains', st);
  check(a.syncs.some((s) => s.authExpired), 'a sync event announced it');
  env.server.reset();
  a.S.upsert('sessions', session(a.S, '2026-06-17', { note: 'three' }));
  a.S.save('settings', { now: true });
  await env.clock.advance(1200000);
  a.fire('online');
  a.visibility('hidden');
  a.visibility('visible');
  a.fire('pagehide');
  await env.clock.drive(a.S.flush());
  check(env.server.log.length === 0, 'no further request of any kind is sent while the token is refused', env.server.trace('A'));
  const c = await reload(env, a);
  check(c.S.status().authExpired === true && c.S.status().pending >= 1 && env.server.log.length === 0, 'a reload remembers it and stays quiet');
  const bad = await env.clock.drive(c.S.configure({ token: 'tok-bad', owner: 'me', repo: 'vault', branch: 'main' }));
  check(bad.ok === false && typeof bad.message === 'string' && c.S.status().authExpired === true && !/tok-bad/.test(bad.message), 'configure() with a wrong token fails and changes nothing', bad);
  env.server.reset();
  env.server.tokens.add('tok-new');
  const good = await env.clock.drive(c.S.configure({ token: 'tok-new', owner: 'me', repo: 'vault', branch: 'main' }));
  check(good.ok === true && c.S.status().authExpired === false && c.S.status().pending === 0, 'configure() with a good token clears it and flushes', [good, c.S.status()]);
  check(env.server.json(sessionFile(2026)).length === 3 && env.server.log.filter((r) => r.auth === 'Bearer tok-new').length === env.server.log.length, 'GitHub received everything, using the new token');
  env.server.readOnly = true;
  c.S.upsert('sessions', session(c.S, '2026-06-18', { note: 'four' }));
  env.server.respHeaders = { 'x-ratelimit-remaining': '0' };
  await env.clock.advance(4000);
  check(c.S.status().authExpired === false && c.S.status().pending === 1 && /slow down/.test(c.S.status().lastError || ''), 'a 403 that is a rate limit is not treated as a bad token', c.S.status());
  env.server.respHeaders = {};
  c.visibility('visible');
  await env.clock.advance(1000);
  check(c.S.status().authExpired === true && c.S.status().pending === 1, 'a plain 403 is', c.S.status());
});

test('12 offline and failing networks: pending survives a reload and retries run', async (env) => {
  const a = await boot(env, 'A');
  a.offline(true);
  const s = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'offline' }));
  env.server.reset();
  await env.clock.advance(60000);
  check(env.server.log.length === 0 && a.S.status().pending === 1 && a.S.status().online === false, 'offline: nothing is sent, the file is pending');
  const c = await reload(env, a, false);
  check(c.S.status().pending === 1 && c.note(s.id) === 'offline' && env.server.log.length === 0, 'pending and data survive a reload while still offline');
  c.offline(false);
  await env.clock.advance(100);
  check(env.server.json(sessionFile(2026)).length === 1 && c.S.status().pending === 0 && c.S.status().online === true, 'the online event pushes it');
  check(JSON.parse(c.storage.map.get('calilog_pending')).length === 0, 'and the stored pending list is empty again');

  env.server.offline.add('A');                              // the browser still says online but the network is down
  c.S.upsert('sessions', session(c.S, '2026-06-16', { note: 'flaky' }));
  await env.clock.advance(5000);
  check(c.S.status().pending === 1 && /reach GitHub/.test(c.S.status().lastError || ''), 'a network failure keeps the file pending with a message', c.S.status());
  env.server.offline.delete('A');
  await env.clock.advance(c.S._hooks.retryMs + 1000);
  check(c.S.status().pending === 0 && c.S.status().lastError === null && env.server.json(sessionFile(2026)).length === 2, 'the slow retry timer pushes it once the network is back', c.S.status());

  env.server.failStatus = 500;
  c.S.upsert('sessions', session(c.S, '2026-06-17', { note: 'server down' }));
  await env.clock.advance(5000);
  check(c.S.status().pending === 1 && c.S.status().authExpired === false && /problem/.test(c.S.status().lastError || ''), 'a 500 keeps the file pending', c.S.status());
  env.server.failStatus = 0;
  c.visibility('visible');
  await env.clock.advance(1000);
  check(c.S.status().pending === 0 && env.server.json(sessionFile(2026)).length === 3, 'and the page becoming visible again retries', c.S.status());

  env.server.offline.add('A');
  const hide = c.S.upsert('sessions', session(c.S, '2026-06-18', { note: 'before hide' }));
  env.server.offline.delete('A');
  env.server.reset();
  c.visibility('hidden');
  await env.clock.advance(0);
  check(env.server.json(sessionFile(2026)).some((r) => r.id === hide.id) && c.S.status().pending === 0, 'hiding the page flushes at once, without waiting for the quiet period');
  check(env.server.log.some((r) => r.method === 'PUT' && r.keepalive), 'using a keepalive request so it can finish while the page closes');
});

test('13 tombstones older than 180 days are pruned on write', async (env) => {
  const a = await boot(env, 'A');
  const s1 = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'goes' }));
  const s2 = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'stays' }));
  a.S.remove('sessions', s1.id);
  await env.clock.drive(a.S.flush());
  check(env.server.json(sessionFile(2026)).some((r) => r.id === s1.id && r.deleted), 'a fresh tombstone is written to GitHub');
  a.skew = 179 * DAY;
  s2.note = 'edit at 179 days';
  a.S.save('sessions');
  await env.clock.drive(a.S.flush());
  check(env.server.json(sessionFile(2026)).some((r) => r.id === s1.id && r.deleted), 'at 179 days it is still there');
  a.skew = 181 * DAY;
  s2.note = 'edit at 181 days';
  a.S.save('sessions');
  await env.clock.drive(a.S.flush());
  const file = env.server.json(sessionFile(2026));
  check(same(file.map((r) => r.id), [s2.id]) && file[0].note === 'edit at 181 days', 'at 181 days the tombstone is dropped from the file', file);
  check(a.S.data.sessions.length === 1 && JSON.parse(a.storage.map.get('calilog_data_sessions')).length === 1, 'and from memory and local storage');
  env.server.addRecord(sessionFile(2026), { id: 'ancient', deleted: true, date: '2026-01-01', updatedAt: START - 200 * DAY });
  env.server.addRecord(sessionFile(2026), { id: 'recent', deleted: true, date: '2026-01-01', updatedAt: START + 181 * DAY - 10 * DAY });
  const b = await boot(env, 'B');
  b.skew = 181 * DAY;
  await env.clock.drive(b.S.pull());
  check(!b.S.data.sessions.some((r) => r.id === 'ancient') && b.S.data.sessions.some((r) => r.id === 'recent'), 'an expired tombstone arriving from GitHub is ignored, a recent one is kept', b.S.data.sessions.map((r) => r.id));
  const old = new FakeStorage({ calilog_data_sessions: JSON.stringify([
    { id: 'x1', deleted: true, date: '2025-01-01', updatedAt: START - 300 * DAY },
    { id: 'x2', deleted: true, date: '2026-06-01', updatedAt: START - 5 * DAY },
    rawSession('x3', '2026-06-02', { updatedAt: START - 400 * DAY })
  ]) });
  const c = await boot(env, 'C', old, false);
  check(same(c.S.data.sessions.map((r) => r.id).sort(), ['x2', 'x3']), 'old tombstones are not loaded from local storage either; old live sessions are never dropped', c.S.data.sessions.map((r) => r.id));
});

test('14 plans and settings: the larger updatedAt wins as a whole object', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  const refs = [a.S.data.settings, a.S.data.plans];
  a.offline(true);
  b.offline(true);
  await env.clock.advance(1000);
  b.S.data.plans.libVersion = 2;
  b.S.data.plans.programmes = { home: { id: 'home', days: [] } };
  b.S.save('plans');
  await env.clock.advance(1000);
  a.S.data.plans.libVersion = 3;
  a.S.data.plans.active = 'gym';
  a.S.save('plans');
  a.S.data.settings.restSound = false;
  a.S.data.settings.goals['pull-up'] = 8;
  a.S.save('settings');
  await env.clock.advance(1000);
  b.S.data.settings.startedOn = '2026-06-01';
  b.S.save('settings');
  check(a.S.data.plans.updatedAt === b.S.data.plans.updatedAt + 1000 && b.S.data.settings.updatedAt > a.S.data.settings.updatedAt, 'save() stamped updatedAt on all four objects');
  a.offline(false);
  await env.clock.advance(100);
  b.offline(false);
  await env.clock.advance(100);
  await converge(env, [a, b]);
  check(same(a.S.data.plans, b.S.data.plans) && a.S.data.plans.libVersion === 3 && a.S.data.plans.active === 'gym' && same(a.S.data.plans.programmes, {}), 'plans: A saved last, so A\'s whole object wins on both', [a.S.data.plans, b.S.data.plans]);
  check(same(a.S.data.settings, b.S.data.settings) && a.S.data.settings.startedOn === '2026-06-01' && a.S.data.settings.restSound === true && same(a.S.data.settings.goals, {}), 'settings: B saved last, so B\'s whole object wins on both (no field-level mixing)', [a.S.data.settings, b.S.data.settings]);
  check(same(env.server.json(DIR + 'settings.json'), a.S.data.settings) && same(env.server.json(DIR + 'plans.json'), a.S.data.plans), 'and GitHub holds the same objects');
  check(a.S.data.settings === refs[0] && a.S.data.plans === refs[1], 'a merge replaces the contents of data.settings and data.plans in place, keeping the objects');
  check(a.changes.some((e) => e.source === 'remote' && e.keys.indexOf('settings') >= 0), 'and A was told about it with a change event');
  a.offline(true);
  b.offline(true);
  a.S.data.settings.dismissed.fromA = true;
  a.S.save('settings');
  b.S.data.settings.dismissed.fromB = true;
  b.S.save('settings');
  check(a.S.data.settings.updatedAt === b.S.data.settings.updatedAt, 'two saves at the same instant tie');
  a.offline(false);
  await env.clock.advance(100);
  b.offline(false);
  await env.clock.advance(100);
  await converge(env, [a, b]);
  check(b.S.data.settings.dismissed.fromB === true && !b.S.data.settings.dismissed.fromA && a.S.data.settings.dismissed.fromA === true, 'a tie goes to the local copy on each device');
});

test('15 export, import (replace and merge), malformed imports', async (env) => {
  const a = await boot(env, 'A', null, false);
  const s1 = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'kept', items: [{ slot: 'x', exerciseId: 'pike-hold', target: null, sets: [{ value: 25, rir: 1, done: true }], pain: false, note: 'good form', skipped: false }] }));
  const gone = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'deleted' }));
  a.S.remove('sessions', gone.id);
  const c1 = a.S.upsert('custom', { id: a.S.uid('c'), name: 'Ring row', category: 'pull', unit: 'reps', perSide: false });
  const c2 = a.S.upsert('custom', { id: a.S.uid('c'), name: 'Old', category: 'core', unit: 'sec', perSide: true });
  a.S.remove('custom', c2.id);
  a.S.data.plans.active = 'gym';
  a.S.data.plans.programmes = { home: { id: 'home', days: [] }, gym: { id: 'gym', days: [{ id: 'd1' }] } };
  a.S.save('plans');
  a.S.data.settings.goals['pull-up'] = 8;
  a.S.data.settings.startedOn = '2026-06-01';
  a.S.save('settings');
  const ex = a.S.exportAll();
  check(ex.app === 'CaliLog' && ex.version === 1 && typeof ex.exportedAt === 'string' && Date.parse(ex.exportedAt) === env.clock.now() && same(Object.keys(ex.data).sort(), ['custom', 'plans', 'sessions', 'settings']), 'exportAll() has the documented envelope', Object.keys(ex));
  check(ex.data.sessions.length === 1 && ex.data.custom.length === 1 && !JSON.stringify(ex).includes('"deleted"'), 'and holds live records only');
  ex.data.sessions[0].note = 'changed the copy';
  check(a.note(s1.id) === 'kept', 'the export is a copy, not the live objects');
  ex.data.sessions[0].note = 'kept';
  const text = JSON.stringify(ex);
  const strip = (e) => { const c = copy(e); delete c.exportedAt; return c; };

  const b = await boot(env, 'B', null, true);
  const r = b.S.importAll(JSON.parse(text), { mode: 'replace' });
  check(r.ok === true && typeof r.message === 'string', 'import(replace) into an empty device succeeds', r);
  check(b.changes.length === 1 && same(b.changes[0].keys.slice().sort(), ['custom', 'plans', 'sessions', 'settings']) && b.changes[0].source === 'import', 'and emits one change event with source import', b.changes);
  check(same(strip(b.S.exportAll()), strip(ex)), 'export then import(replace) round-trips exactly');
  check(same(b.S.sessions()[0].items, a.S.sessions()[0].items) && b.S.data.settings.updatedAt === a.S.data.settings.updatedAt, 'including nested data and updatedAt values');
  await env.clock.drive(b.S.flush());
  check(env.server.json(sessionFile(2026)).length === 1 && env.server.json(DIR + 'custom.json').length === 1 && env.server.json(DIR + 'plans.json').active === 'gym', 'imported data is pushed to GitHub');
  const again = b.S.importAll(text, { mode: 'replace' });
  check(again.ok === true && b.changes.length === 1, 'importing the same file again (as text) changes nothing and emits nothing', again);

  const c = await boot(env, 'C', null, false);
  const own = c.S.upsert('sessions', session(c.S, '2026-06-20', { note: 'only on C' }));
  c.S.upsert('custom', { id: c.S.uid('c'), name: 'Only C', category: 'push', unit: 'reps', perSide: false });
  const sessionsRef = c.S.data.sessions;
  c.S.importAll(JSON.parse(text), { mode: 'replace' });
  check(same(c.ids(), [s1.id]) && c.S.custom().length === 1 && c.S.custom()[0].id === c1.id, 'import(replace) on a device with data leaves exactly the backup\'s records live');
  check(c.S.data.sessions === sessionsRef && c.S.data.sessions.some((x) => x.id === own.id && x.deleted === true), 'the records it left out are tombstoned (so the replacement also wins on other devices), in place');
  check(c.S.status().pending === 4, 'and every changed file is pending', c.S.status());

  const d = await boot(env, 'D', null, false);
  d.S.importAll(JSON.parse(text), { mode: 'replace' });
  await env.clock.advance(1000);
  d.S.get('sessions', s1.id).note = 'newer on D';
  d.S.save('sessions');
  const onlyD = d.S.upsert('sessions', session(d.S, '2026-06-21', { note: 'only on D' }));
  const nChanges = d.changes.length;
  const m1 = d.S.importAll(JSON.parse(text), { mode: 'merge' });
  check(m1.ok && d.note(s1.id) === 'newer on D' && d.S.get('sessions', onlyD.id) !== undefined && d.changes.length === nChanges, 'import(merge): a newer local record beats the backup, local-only records stay, nothing changed so no event', m1);
  const newer = copy(ex);
  newer.data.sessions[0].note = 'from a newer backup';
  newer.data.sessions[0].updatedAt = d.S.get('sessions', s1.id).updatedAt + 5000;
  newer.data.sessions.push(rawSession('extra1', '2026-05-01', { note: 'extra', updatedAt: 5 }));
  const m2 = d.S.importAll(newer, { mode: 'merge' });
  check(m2.ok && d.note(s1.id) === 'from a newer backup' && d.note('extra1') === 'extra' && d.S.get('sessions', onlyD.id) !== undefined, 'import(merge): a newer backup record wins, new ones are added, nothing is deleted', m2);
  check(d.changes.length === nChanges + 1 && d.changes[nChanges].source === 'import' && same(d.changes[nChanges].keys, ['sessions']), 'and exactly one change event names the changed key', d.changes.slice(nChanges));
  const killer = { app: 'CaliLog', version: 1, exportedAt: '2026-06-15T00:00:00Z', data: { sessions: [{ id: onlyD.id, deleted: true, date: '2026-06-21', updatedAt: d.S.get('sessions', onlyD.id).updatedAt + 1 }] } };
  d.S.importAll(killer, { mode: 'merge' });
  check(d.S.get('sessions', onlyD.id) === undefined, 'import(merge): a newer tombstone in the backup deletes the record');
  const old = copy(ex);
  old.data.settings.updatedAt = 1;
  old.data.settings.goals = { 'other': 1 };
  d.S.importAll(old, { mode: 'merge' });
  check(d.S.data.settings.goals['pull-up'] === 8 && !d.S.data.settings.goals.other, 'import(merge): an older settings object loses to the local one');

  const e = await boot(env, 'E', null, false);
  e.S.upsert('sessions', session(e.S, '2026-06-22', { note: 'E data' }));
  const snapshot = () => JSON.stringify(e.S.data) + JSON.stringify(Array.from(e.storage.map.entries()));
  const before = snapshot();
  const evBefore = e.changes.length;
  const good = ex.data.sessions[0];
  const bads = [
    ['null', null], ['text that is not JSON', 'not json at all'], ['a number', 42], ['a list', []],
    ['another app', { app: 'OtherApp', version: 1, data: { sessions: [good] } }],
    ['no app name', { version: 1, data: { sessions: [good] } }],
    ['a newer version', { app: 'CaliLog', version: 2, data: { sessions: [good] } }],
    ['no data', { app: 'CaliLog', version: 1 }],
    ['empty data', { app: 'CaliLog', version: 1, data: {} }],
    ['sessions that are not a list', { app: 'CaliLog', version: 1, data: { sessions: 'x' } }],
    ['a session with a bad date', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { date: 'yesterday' })] } }],
    ['a session without an id', { app: 'CaliLog', version: 1, data: { sessions: [{ date: '2026-01-01', items: [] }] } }],
    ['a session without items', { app: 'CaliLog', version: 1, data: { sessions: [{ id: 'q', date: '2026-01-01' }] } }],
    ['custom exercises without a name', { app: 'CaliLog', version: 1, data: { custom: [{ id: 'c' }] } }],
    ['plans that are a list', { app: 'CaliLog', version: 1, data: { plans: [] } }],
    ['plans with a far-future updatedAt and nothing else', { app: 'CaliLog', version: 1, data: { plans: { updatedAt: 9e15 } } }],
    ['plans without programmes', { app: 'CaliLog', version: 1, data: { plans: { updatedAt: 5, active: 'home' } } }],
    ['plans with an unknown active programme', { app: 'CaliLog', version: 1, data: { plans: { updatedAt: 5, active: 'moon', programmes: {} } } }],
    ['settings with a negative updatedAt', { app: 'CaliLog', version: 1, data: { settings: { updatedAt: -5 } } }],
    ['a session with updatedAt 1e300', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { updatedAt: 1e300 })] } }],
    ['a tombstone with a text updatedAt', { app: 'CaliLog', version: 1, data: { sessions: [{ id: 'z', deleted: true, updatedAt: 'soon' }] } }],
    ['session items that are not objects', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { items: [7, 'x', null] })] } }],
    ['an item without sets', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { items: [{ exerciseId: 'dip' }] })] } }],
    ['an item without an exerciseId', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { items: [{ sets: [] }] })] } }],
    ['a session note that is a number', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { note: 5 })] } }],
    ['an exercise with 201 sets', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { items: [{ exerciseId: 'dip', sets: Array.from({ length: 201 }, () => ({ value: 1, rir: null, done: true })) }] })] } }],
    ['a session with 201 exercises', { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { items: Array.from({ length: 201 }, () => ({ exerciseId: 'dip', sets: [] })) })] } }],
    ['a deleted session that still carries 5000 exercises', { app: 'CaliLog', version: 1, data: { sessions: [{ id: 'gone', deleted: true, updatedAt: 5, items: Array.from({ length: 5000 }, () => ({ exerciseId: 'dip', sets: [] })) }] } }],
    ['a good part and a bad part', { app: 'CaliLog', version: 1, data: { sessions: [good], custom: 'bad' } }]
  ];
  for (const [label, bad] of bads) {
    for (const mode of ['merge', 'replace']) {
      let res = null, threw = null;
      try { res = e.S.importAll(bad, { mode }); } catch (x) { threw = x; }
      check(!threw && res && res.ok === false && typeof res.message === 'string' && res.message.length > 5, 'malformed import (' + label + ', ' + mode + ') returns ok:false with a message', threw ? String(threw) : res);
    }
  }
  check(snapshot() === before && e.changes.length === evBefore, 'none of the malformed imports changed memory, storage or emitted anything');
  for (const mode of ['merge', 'replace']) {
    const sets200 = { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { id: 'edge-sets-' + mode, items: [{ exerciseId: 'dip', sets: Array.from({ length: 200 }, () => ({ value: 1, rir: null, done: true })) }] })] } };
    const items200 = { app: 'CaliLog', version: 1, data: { sessions: [Object.assign({}, good, { id: 'edge-items-' + mode, items: Array.from({ length: 200 }, () => ({ exerciseId: 'dip', sets: [] })) })] } };
    const r1 = e.S.importAll(sets200, { mode });
    const kept = r1.ok === true && e.S.get('sessions', 'edge-sets-' + mode).items[0].sets.length === 200;
    const r2 = e.S.importAll(items200, { mode });
    check(kept && r2.ok === true && e.S.get('sessions', 'edge-items-' + mode).items.length === 200, 'sessions exactly at the size limits (200 sets, 200 exercises) are still accepted (' + mode + ')', [r1, r2]);
  }
});

test('16 a file over 1 MB (empty content with a size) is read through the raw media type', async (env) => {
  env.server.bigLimit = 80;
  const rec = (id, d, note) => JSON.stringify(rawSession(id, d, { note, updatedAt: START - 1000 }));
  env.server.write(sessionFile(2026), '[\n' + rec('big1', '2026-06-01', 'first') + ',\n' + rec('big2', '2026-06-02', 'naïve second') + '\n]');
  env.server.write(DIR + 'settings.json', JSON.stringify({ updatedAt: START - 500, startedOn: '2026-05-01', goals: { dip: 12 }, pathLevels: {}, restSound: false, dismissed: {} }, null, 1));
  const a = await boot(env, 'A');
  check(a.ids().length === 2 && a.note('big2') === 'naïve second', 'the sessions in an oversized file are read', a.ids());
  check(a.S.data.settings.startedOn === '2026-05-01' && a.S.data.settings.goals.dip === 12 && a.S.data.settings.restSound === false, 'and so is an oversized object file');
  const gets = env.server.log.filter((r) => r.method === 'GET' && r.path.indexOf('sessions-2026.json') >= 0);
  check(gets.length === 2 && gets[0].accept === 'application/vnd.github+json' && gets[1].accept === RAW, 'the file is fetched normally, then again with the raw media type', gets.map((g) => g.accept));
  env.server.reset();
  const shaBefore = env.server.files.get(sessionFile(2026)).sha;
  a.S.get('sessions', 'big1').note = 'edited';
  a.S.save('sessions', { now: true });
  await env.clock.advance(0);
  const put = env.server.log.find((r) => r.method === 'PUT');
  check(put && JSON.parse(put.body).sha === shaBefore && env.server.count('PUT') === 1 && env.server.log.every((r) => r.status !== 409), 'the PUT uses the sha from the first response and succeeds (no conflict)');
  check(env.server.json(sessionFile(2026)).find((r) => r.id === 'big1').note === 'edited' && env.server.count('PUT', 'settings.json') === 0, 'GitHub has the edit; the unchanged settings file was not rewritten');
});

test('17 non-ASCII text survives the base64 round trip byte for byte', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  const notes = ['', 'a', 'ab', 'abc', 'abcd', 'Café déjà vu, naïve, Ångström', 'Ελληνικά 日本語 pike hold 30 s', '💪🏽 𝒳 😀 ✓ — “quotes” …', 'é', '€', '💪', 'tab\there\nnew line \u0000 nul',
    '€'.repeat(100000) + '💪', 'x'.repeat(8191), 'x'.repeat(8192), 'é'.repeat(5000)];
  const made = notes.map((n, i) => a.S.upsert('sessions', session(a.S, '2026-06-' + String(10 + (i % 15)), { note: n })));
  await env.clock.drive(a.S.flush());
  const remote = env.server.json(sessionFile(2026));
  check(notes.every((n, i) => Buffer.from(remote.find((r) => r.id === made[i].id).note, 'utf8').equals(Buffer.from(n, 'utf8'))), 'every note arrives on GitHub byte for byte (' + notes.length + ' notes)');
  const raw = Buffer.from(env.server.files.get(sessionFile(2026)).content, 'base64').toString('utf8');
  check(raw.indexOf('Ελληνικά 日本語') > 0 && raw.indexOf('💪🏽 𝒳 😀') > 0 && raw.indexOf('Café déjà vu') > 0, 'the stored bytes are UTF-8 text, not escaped');
  await env.clock.drive(b.S.pull());
  check(notes.every((n, i) => b.note(made[i].id) === n), 'and the other device reads them all back unchanged');
  const c = await reload(env, a);
  check(notes.every((n, i) => c.note(made[i].id) === n), 'local storage keeps them too');
  env.server.write(DIR + 'custom.json', '[\n' + JSON.stringify({ id: 'cx', name: '日本語 💪 café', category: 'pull', unit: 'reps', perSide: false, updatedAt: START - 5 }) + '\n]');
  await env.clock.drive(a.S.pull());
  check(a.S.get('custom', 'cx') && a.S.get('custom', 'cx').name === '日本語 💪 café', 'a file written elsewhere in UTF-8 (base64 with line breaks) is decoded correctly');
});

test('18 pull() emits change with the changed keys, and nothing when nothing changed', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  const before = a.changes.length;
  check((await env.clock.drive(a.S.pull())) === false && a.changes.length === before, 'a pull with nothing new resolves false and emits nothing');
  b.S.upsert('sessions', session(b.S, '2026-06-15', { note: 'B session' }));
  b.S.data.settings.restSound = false;
  b.S.save('settings');
  await env.clock.drive(b.S.flush());
  const changed = await env.clock.drive(a.S.pull());
  const ev = a.changes.slice(before);
  check(changed === true && ev.length === 1 && ev[0].source === 'remote' && same(ev[0].keys.slice().sort(), ['sessions', 'settings']), 'new remote data: resolves true and emits one event naming the keys', [changed, ev]);
  check(a.ids().length === 1 && a.S.data.settings.restSound === false, 'and memory was updated');
  check((await env.clock.drive(a.S.pull())) === false && a.changes.length === before + 1, 'pulling again emits nothing');
  const mine = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'A local only' }));
  const pulled = await env.clock.drive(a.S.pull());
  check(pulled === false && a.changes.length === before + 1, 'a pull where only the local side is newer emits nothing');
  check(env.server.json(sessionFile(2026)).some((r) => r.id === mine.id) && a.S.status().pending === 0, 'but pushes the newer local data straight away');
  await env.clock.drive(b.S.pull());
  check(b.changes.length > 0 && b.changes[b.changes.length - 1].keys[0] === 'sessions', 'the other device then sees that change');
  const last = a.syncs[a.syncs.length - 1];
  check(a.syncs.length > 0 && last.pending === 0 && last.syncing === false && last.lastSyncAt === a.S.status().lastSyncAt, 'sync events carry the status()');
  const off = a.syncs.length;
  a.S.off('sync', () => {});
  const handler = () => { throw new Error('listener bug'); };
  a.S.on('change', handler);
  b.S.upsert('sessions', session(b.S, '2026-06-17', { note: 'B again' }));
  await env.clock.drive(b.S.flush());
  await env.clock.drive(a.S.pull());
  a.S.off('change', handler);
  check(a.ids().length === 3 && a.consoleErrors === 1 && a.syncs.length >= off, 'a listener that throws does not break the store (it is logged)', a.consoleErrors);
});

test('19 keys outside the calilog_ prefix are never read or written', async (env) => {
  const foreign = { otherapp_sessions: '[{"id":"f1"}]', otherapp_gh: '{"token":"tok-good","owner":"me","repo":"vault"}', gh_token: 'tok-good', gh_repo: 'me/vault', theme: 'dark' };
  const st = new FakeStorage(Object.assign({}, foreign));
  const a = await boot(env, 'A', st, false);
  check(a.S.status().configured === false && a.S.config().hasToken === false && a.S.sessions().length === 0, 'another app\'s token and data are not picked up');
  check(env.server.log.length === 0, 'so nothing is sent to GitHub');
  a.fire('storage', { key: 'otherapp_sessions', newValue: '[{"id":"f2","date":"2026-01-01","items":[]}]' });
  a.fire('storage', { key: 'gh_token', newValue: 'other' });
  check(a.S.sessions().length === 0 && a.changes.length === 0, 'storage events for foreign keys are ignored');
  a.fire('storage', { key: 'calilog_data_sessions', newValue: JSON.stringify([rawSession('tab2', '2026-06-15', { note: 'from another tab' })]) });
  check(a.ids().length === 1 && a.changes.length === 1 && a.changes[0].source === 'remote', 'while an event for one of ours (another tab) is merged and announced');
  const r = await env.clock.drive(a.S.configure(CFG));
  a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'x' }));
  a.S.data.settings.goals.dip = 5;
  a.S.save('settings');
  a.S.importAll(a.S.exportAll(), { mode: 'merge' });
  await env.clock.drive(a.S.flush());
  a.S.disconnect();
  a.S.save('sessions');
  const b = await reload(env, a);
  check(r.ok, 'configure() worked');
  const keys = Array.from(st.touched);
  check(keys.length > 0 && keys.every((k) => k.indexOf('calilog_') === 0), 'every key the store touched starts with calilog_', keys.filter((k) => k.indexOf('calilog_') !== 0));
  check(st.enumerated === false && st.cleared === false, 'storage was never enumerated or cleared');
  check(Object.keys(foreign).every((k) => st.map.get(k) === foreign[k]), 'the foreign keys are exactly as they were');
  check(b.S.status().configured === false, 'and after disconnect() a reload is still not configured');
});

test('20 the token is never exposed; disconnect() removes it', async (env) => {
  const a = await boot(env, 'A');
  a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'x' }));
  const cfg = a.S.config();
  check(same(cfg, { owner: 'me', repo: 'vault', branch: 'main', hasToken: true }), 'config() returns owner, repo, branch and hasToken only', cfg);
  const everything = JSON.stringify([a.S.config(), a.S.exportAll(), a.S.status(), a.S.data, a.syncs, a.changes]);
  check(!everything.includes('tok-good'), 'config(), exportAll(), status(), data and every event are free of the token');
  check(!JSON.stringify(a.S.exportAll()).includes('calilog_gh') && Array.from(a.storage.map.entries()).filter(([k, v]) => v.includes('tok-good')).map(([k]) => k).join() === 'calilog_gh', 'in local storage the token is only in calilog_gh');
  env.server.reset();
  const same2 = await env.clock.drive(a.S.configure({ token: '', owner: 'me', repo: 'vault', branch: 'main' }));
  check(same2.ok && env.server.log.length > 0 && env.server.log.every((r) => r.auth === 'Bearer tok-good') && a.S.config().hasToken, 'a blank token keeps the stored one');
  const pasted = await env.clock.drive(a.S.configure({ token: '', owner: '', repo: 'https://github.com/me/vault.git' }));
  check(pasted.ok && a.S.config().owner === 'me' && a.S.config().repo === 'vault' && a.S.config().branch === 'main', 'a pasted repository address is understood, and the branch defaults to the repository\'s');
  const wrong = await env.clock.drive(a.S.configure({ token: 'tok-good', owner: 'me', repo: 'nope', branch: 'main' }));
  check(wrong.ok === false && /find/.test(wrong.message) && a.S.config().repo === 'vault', 'a wrong repository fails with a message and keeps the old settings', wrong);
  const nobranch = await env.clock.drive(a.S.configure({ token: 'tok-good', owner: 'me', repo: 'vault', branch: 'ghost' }));
  check(nobranch.ok === false && /branch/.test(nobranch.message) && a.S.config().branch === 'main', 'a missing branch fails with a message');
  await env.clock.drive(a.S.flush());
  a.S.disconnect();
  check(same(a.S.config(), { owner: '', repo: '', branch: '', hasToken: false }) && a.S.status().configured === false, 'disconnect() clears the configuration');
  check(!a.storage.map.has('calilog_gh') && !Array.from(a.storage.map.values()).some((v) => v.includes('tok-good')), 'and removes the token from local storage');
  env.server.reset();
  const keep = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'after' }));
  await env.clock.advance(60000);
  check(env.server.log.length === 0 && a.note(keep.id) === 'after' && a.S.sessions().length === 2, 'afterwards nothing is sent, and local data is untouched');
  const fresh = await boot(env, 'F', null, false);
  const noToken = await env.clock.drive(fresh.S.configure({ token: '', owner: 'me', repo: 'vault' }));
  const badToken = await env.clock.drive(fresh.S.configure({ token: 'tok-bad', owner: 'me', repo: 'vault' }));
  check(noToken.ok === false && badToken.ok === false && !badToken.message.includes('tok-bad') && fresh.S.config().hasToken === false && !fresh.storage.map.has('calilog_gh'), 'configure() without a token, or with one GitHub refuses, stores nothing', [noToken, badToken]);
  env.server.isPublic = true;
  const before = env.server.log.length;
  const pub = await env.clock.drive(fresh.S.configure({ token: 'tok-good', owner: 'me', repo: 'vault' }));
  const sent = env.server.log.slice(before);
  env.server.isPublic = false;
  check(pub.ok === false && /public repository/.test(pub.message) && !pub.message.includes('tok-good') && fresh.S.config().hasToken === false && !fresh.storage.map.has('calilog_gh') && fresh.S.status().configured === false && !sent.some((l) => /PUT/.test(JSON.stringify(l))),
    'configure() refuses a public repository: nothing is stored and nothing is written there', [pub, sent]);
  env.server.omitPrivate = true;
  const unsure = await env.clock.drive(fresh.S.configure({ token: 'tok-good', owner: 'me', repo: 'vault' }));
  env.server.omitPrivate = false;
  check(unsure.ok === false && /did not say whether/.test(unsure.message) && fresh.S.config().hasToken === false && !fresh.storage.map.has('calilog_gh') && fresh.S.status().configured === false,
    'configure() also refuses when GitHub does not say the repository is private', unsure);
  const priv = await env.clock.drive(fresh.S.configure({ token: 'tok-good', owner: 'me', repo: 'vault' }));
  check(priv.ok === true && fresh.S.status().configured === true, 'the same details work once the repository is private', priv);
});

test('21 two tabs on one storage: a save never replaces the other tab\'s records (read-merge-write)', async (env) => {
  const KEY = 'calilog_data_sessions';
  const st = new FakeStorage();
  const a = await boot(env, 'A', st, false), b = await boot(env, 'B', st, false);
  const sb = b.S.upsert('sessions', session(b.S, '2026-06-15', { note: 'tab B' }));
  const staleEvent = st.map.get(KEY);                         // what B's write looked like when it was made
  const nA = a.changes.length;
  const sa = a.S.upsert('sessions', session(a.S, '2026-06-16', { note: 'tab A' }));   // before A has heard about B's write
  const stored = () => JSON.parse(st.map.get(KEY)).map((r) => r.id).sort();
  check(same(stored(), [sa.id, sb.id].sort()), 'storage holds both records after A saves (A did not overwrite B\'s)', stored());
  check(same(a.ids(), [sa.id, sb.id].sort()) && a.changes.length === nA + 1 && a.changes[nA].source === 'remote' && same(a.changes[nA].keys, ['sessions']), 'A merged B\'s record into memory and announced it', a.changes.slice(nA));
  a.fire('storage', { key: KEY, newValue: staleEvent });
  b.fire('storage', { key: KEY, newValue: st.map.get(KEY) });
  check(same(b.ids(), [sa.id, sb.id].sort()) && b.changes.length === 1 && b.changes[0].source === 'remote', 'B learns about A\'s record from the storage event', b.changes);
  check(a.changes.length === nA + 1 && a.note(sb.id) === 'tab B', 'the late, stale event is a no-op on A (no second change event)');
  check(same(stored(), [sa.id, sb.id].sort()), 'storage still holds both records');
  const c = await reload(env, a, false);
  check(same(c.ids(), [sa.id, sb.id].sort()) && c.note(sb.id) === 'tab B' && c.note(sa.id) === 'tab A', 'a reload shows both records');

  const nB = b.changes.length;
  a.S.remove('sessions', sb.id);                              // a delete in one tab...
  b.S.get('sessions', sa.id).note = 'B edits A\'s session';   // ...and an edit in the other, before either event arrives
  b.S.save('sessions');
  check(b.S.get('sessions', sb.id) === undefined && b.note(sa.id) === 'B edits A\'s session' && b.changes.length === nB + 1, 'B merges A\'s newer delete before writing, and keeps its own edit', b.changes.slice(nB));
  const final = JSON.parse(st.map.get(KEY));
  check(final.find((r) => r.id === sb.id).deleted === true && final.find((r) => r.id === sa.id).note === 'B edits A\'s session', 'storage holds the delete and the edit');
  // a third writer puts a record straight into storage; the storage event makes the tab adopt it AND write the merged state
  const raw = JSON.parse(st.map.get(KEY));
  raw.push(rawSession('tab-c', '2026-06-18', { note: 'from tab C', updatedAt: env.clock.now() + 1 }));
  st.map.set(KEY, JSON.stringify(raw));
  a.fire('storage', { key: KEY, newValue: st.map.get(KEY) });
  check(a.note('tab-c') === 'from tab C' && a.note(sa.id) === 'B edits A\'s session', 'a storage event brings in a record written by another tab, and A also has B\'s edit');
  check(JSON.parse(st.map.get(KEY)).some((r) => r.id === 'tab-c'), 'and what A stores still contains the other tab\'s record');

  const sets = await boot(env, 'S1', new FakeStorage(), false), sets2 = await boot(env, 'S2', sets.storage, false);
  sets2.S.data.settings.goals.dip = 12;
  sets2.S.save('settings');
  await env.clock.advance(1000);
  sets.S.data.settings.restSound = false;
  sets.S.save('settings');
  check(sets.S.data.settings.restSound === false && sets.S.data.settings.goals.dip === undefined, 'settings (whole-object rule): the tab that saved later wins; it does not blend fields');
  check(JSON.parse(sets.storage.map.get('calilog_data_settings')).restSound === false, 'and storage holds that object');
});

test('22 plans and settings seeded before the first pull: stamp:false never beats the synced copy', async (env) => {
  const edited = { home: { id: 'home', tag: 'user edited', days: [] } }, seed = { home: { id: 'home', tag: 'library seed', days: [] } };
  const variants = [['stamp:false', { stamp: false }], ['plain save', undefined]];
  for (const [label, opts] of variants) {
    env.server.files.clear();
    const n = label === 'plain save' ? '2' : '1';
    const a = await boot(env, 'A' + n);
    a.S.data.plans.programmes = copy(edited);
    a.S.data.plans.libVersion = 1;
    a.S.data.settings.startedOn = '2026-05-01';
    a.S.save('plans');
    a.S.save('settings');
    await env.clock.drive(a.S.flush());
    check(env.server.json(DIR + 'plans.json').programmes.home.tag === 'user edited', label + ': A\'s edited programme is on GitHub');
    await env.clock.advance(5000);
    const b = await boot(env, 'B' + n, null, false);                    // a new device, not connected yet
    b.S.data.plans.programmes = copy(seed);
    b.S.data.plans.libVersion = 1;
    b.S.save('plans', opts);
    b.S.data.settings.startedOn = '2026-06-01';
    b.S.save('settings', opts);
    const r = await env.clock.drive(b.S.configure(CFG));
    await env.clock.drive(b.S.flush());
    const ghTag = env.server.json(DIR + 'plans.json').programmes.home.tag;
    if (opts) {
      check(r.ok && ghTag === 'user edited' && b.S.data.plans.programmes.home.tag === 'user edited', 'stamp:false: after connecting, B shows A\'s programme and GitHub still has it', [r, ghTag]);
      check(env.server.json(DIR + 'settings.json').startedOn === '2026-05-01' && b.S.data.settings.startedOn === '2026-05-01', 'stamp:false: the same for settings');
      check(b.S.data.plans.updatedAt === a.S.data.plans.updatedAt, 'and B\'s plans carry A\'s updatedAt');
    } else {
      check(r.ok && ghTag === 'library seed' && b.S.data.plans.updatedAt > a.S.data.plans.updatedAt, 'plain save (documented): a normal save before the first pull claims "newest" and replaces the synced copy', [ghTag]);
    }
  }
  env.server.files.clear();
  const c = await boot(env, 'C', null, false);
  c.S.data.plans.programmes = copy(seed);
  c.S.save('plans', { stamp: false });
  check(c.S.data.plans.updatedAt === 0 && c.S.status().pending === 1, 'a stamp:false save leaves updatedAt alone (the file is still queued for the first connection)');
  await env.clock.drive(c.S.configure(CFG));
  await env.clock.drive(c.S.flush());
  const onGh = env.server.json(DIR + 'plans.json');
  check(onGh && onGh.programmes.home.tag === 'library seed' && onGh.updatedAt === 0, 'when GitHub has no plans file yet, the seed is written (with updatedAt 0, so any real edit beats it)', onGh);
  await env.clock.advance(1000);
  const d = await boot(env, 'D', null, false);
  d.S.data.plans.programmes = copy(edited);
  d.S.save('plans');
  await env.clock.drive(d.S.configure(CFG));
  check(env.server.json(DIR + 'plans.json').programmes.home.tag === 'user edited', 'and a real edit on another device replaces the seed');
});

test('23 init() called again does not throw away records that could not be written to storage', async (env) => {
  const st = new FakeStorage();
  const a = await boot(env, 'A', st, false);
  const arr = a.S.data.sessions, data = a.S.data;
  st.failSet = true;
  const s = a.S.upsert('sessions', session(a.S, '2026-06-15', { note: 'only in memory' }));
  check(typeof a.S.status().lastError === 'string' && !st.map.has('calilog_data_sessions'), 'storage is failing: the record exists only in memory');
  await env.clock.drive(a.S.init());
  check(a.ids().length === 1 && a.note(s.id) === 'only in memory' && a.S.get('sessions', s.id) === s, 'a second init() keeps the record (and its object)');
  check(a.S.data === data && a.S.data.sessions === arr, 'and keeps data and data.sessions the same objects');
  st.failSet = false;
  await env.clock.drive(a.S.init());
  check(!!st.map.get('calilog_data_sessions') && JSON.parse(st.map.get('calilog_data_sessions')).length === 1 && a.S.status().lastError === null, 'once storage works again, init() writes the record and clears the error');
  const b = await boot(env, 'B', st, false);
  const sb = b.S.upsert('sessions', session(b.S, '2026-06-16', { note: 'saved in another tab' }));
  const n = a.changes.length;
  await env.clock.drive(a.S.init());
  check(a.ids().length === 2 && a.note(sb.id) === 'saved in another tab' && a.changes.length === n + 1 && a.changes[n].source === 'remote', 'a second init() also folds in what another tab stored, and says so with a change event', a.changes.slice(n));
  const n2 = a.changes.length;
  await env.clock.drive(a.S.init());
  check(a.changes.length === n2 && a.ids().length === 2, 'and a third one changes nothing and emits nothing');
});

test('24 values that could corrupt or freeze sync: __proto__ keys and wild updatedAt', async (env) => {
  const a = await boot(env, 'A', null, false);
  const protoOf = (o) => Object.getPrototypeOf(Object.getPrototypeOf(o));
  const evil = '{"app":"CaliLog","version":1,"data":{"settings":{"__proto__":{"evil":true},"startedOn":"2026-01-02","updatedAt":5}}}';
  const r1 = a.S.importAll(evil, { mode: 'merge' });
  check(r1.ok && a.S.data.settings.startedOn === '2026-01-02' && a.S.data.settings.evil === undefined && protoOf(a.S.data.settings) === null, 'importing settings with a "__proto__" key (merge) does not change the prototype', r1);
  const b = await boot(env, 'B', null, false);
  const r2 = b.S.importAll(evil, { mode: 'replace' });
  check(r2.ok && b.S.data.settings.startedOn === '2026-01-02' && b.S.data.settings.evil === undefined && protoOf(b.S.data.settings) === null, 'and neither does import(replace)', r2);
  const evilPlans = '{"app":"CaliLog","version":1,"data":{"plans":{"__proto__":{"evil":true},"active":"gym","programmes":{},"libVersion":1,"updatedAt":5}}}';
  const r3 = a.S.importAll(evilPlans, { mode: 'merge' });
  check(r3.ok && a.S.data.plans.active === 'gym' && a.S.data.plans.evil === undefined && protoOf(a.S.data.plans) === null, 'nor does a plans object with a "__proto__" key', r3);
  const sess = '{"app":"CaliLog","version":1,"data":{"sessions":[{"__proto__":{"evil":true},"id":"px","date":"2026-06-01","items":[],"updatedAt":5}]}}';
  a.S.importAll(sess, { mode: 'merge' });
  a.S.importAll(sess.replace('"note"', '"x"').replace('"updatedAt":5', '"updatedAt":6,"note":"again"'), { mode: 'merge' });
  check(a.S.get('sessions', 'px') && a.S.get('sessions', 'px').evil === undefined && protoOf(a.S.get('sessions', 'px')) === null && a.note('px') === 'again', 'nor does a record with one, even when it is merged over an existing record');

  // the same through GitHub files
  const c = await boot(env, 'C');
  env.server.write(DIR + 'settings.json', '{"__proto__":{"evil":true},"startedOn":"2026-03-03","updatedAt":' + (env.clock.now() + 1000) + '}');
  await env.clock.drive(c.S.pull());
  check(c.S.data.settings.startedOn === '2026-03-03' && c.S.data.settings.evil === undefined && protoOf(c.S.data.settings) === null, 'a GitHub file with a "__proto__" key is read safely too');

  // a wild updatedAt from GitHub is clamped, so the record can still be edited and synced
  const wild = rawSession('wild', '2026-06-01', { note: 'wild', updatedAt: 9e15 });
  env.server.addRecord(sessionFile(2026), wild);
  env.server.addRecord(sessionFile(2026), rawSession('huge', '2026-06-02', { note: 'huge', updatedAt: 1e300 }));
  await env.clock.drive(c.S.pull());
  const limit = env.clock.now() + DAY;
  check(c.note('wild') === 'wild' && c.S.get('sessions', 'wild').updatedAt <= limit && c.S.get('sessions', 'huge').updatedAt <= limit, 'a record from GitHub with updatedAt 9e15 or 1e300 is clamped to one day ahead', [c.S.get('sessions', 'wild').updatedAt, limit]);
  const before = c.S.get('sessions', 'huge').updatedAt;
  c.S.get('sessions', 'huge').note = 'edited after clamp';
  c.S.get('sessions', 'wild').note = 'edited too';
  c.S.save('sessions');
  check(c.S.get('sessions', 'huge').updatedAt > before, 'and an edit is stamped higher than the clamped value');
  await env.clock.drive(c.S.flush());
  const gh = env.server.json(sessionFile(2026));
  check(gh.find((r) => r.id === 'huge').note === 'edited after clamp' && gh.find((r) => r.id === 'wild').note === 'edited too' && c.S.status().pending === 0, 'the edits sync to GitHub');
  // and the same for text found in local storage
  const st = new FakeStorage({ calilog_data_sessions: JSON.stringify([rawSession('ls', '2026-06-03', { note: 'in storage', updatedAt: 1e300 })]),
    calilog_data_settings: JSON.stringify({ updatedAt: 9e15, startedOn: '2026-04-04' }) });
  const d = await boot(env, 'D', st, false);
  check(d.S.get('sessions', 'ls').updatedAt <= env.clock.now() + DAY && d.S.data.settings.updatedAt <= env.clock.now() + DAY && d.S.data.settings.startedOn === '2026-04-04', 'local storage values are clamped on load too');
  const dBefore = d.S.get('sessions', 'ls').updatedAt;
  d.S.get('sessions', 'ls').note = 'edited';
  d.S.save('sessions');
  check(d.S.get('sessions', 'ls').updatedAt > dBefore, 'and a record loaded that way can still be stamped higher');
});

test('25 a window that stays open and in view looks again when it gets the focus back', async (env) => {
  const a = await boot(env, 'A'), b = await boot(env, 'B');
  await env.clock.advance(3 * 3600000);                     // A's window is left open and visible for three hours
  b.S.data.plans.active = 'gym';                            // meanwhile the other device changes the plan
  b.S.save('plans');
  await env.clock.drive(b.S.flush());
  env.server.reset();
  await env.clock.advance(3600000);
  check(a.S.data.plans.active !== 'gym' && env.server.count('GET', null, 'A') === 0, 'nothing tells a window that stays visible to look again', env.server.trace('A'));
  a.fire('focus');
  await env.clock.advance(1000);
  check(a.S.data.plans.active === 'gym' && a.changes.some((c) => c.source === 'remote' && c.keys.indexOf('plans') >= 0), 'the focus coming back fetches what the other device changed', env.server.trace('A'));
  check(env.server.count('PUT', null, 'A') === 0 && a.S.status().pending === 0, 'and writes nothing', env.server.trace('A'));
  // an edit made now builds on the fetched plan, so it cannot put the old one back
  a.S.data.plans.libVersion = 7;
  a.S.save('plans');
  await env.clock.drive(a.S.flush());
  await env.clock.drive(b.S.pull());
  check(b.S.data.plans.active === 'gym' && b.S.data.plans.libVersion === 7, 'an edit made after that keeps the other device\'s change', [b.S.data.plans.active, b.S.data.plans.libVersion]);
  // not more often than once a minute, however often the focus moves
  env.server.reset();
  a.fire('focus');
  a.fire('focus');
  await env.clock.advance(30000);
  a.fire('focus');
  await env.clock.advance(1000);
  check(env.server.log.filter((r) => r.dev === 'A').length === 0, 'within a minute of the last look the focus sends nothing', env.server.trace('A'));
  await env.clock.advance(60000);
  a.fire('focus');
  a.fire('focus');
  await env.clock.advance(1000);
  check(env.server.count('GET', null, 'A') === 1 && env.server.count('PUT', null, 'A') === 0, 'after a minute it looks once (one listing, nothing else)', env.server.trace('A'));
  // a focus that came too soon to look does not hold back the next one that is due
  await env.clock.advance(120000);
  await env.clock.drive(a.S.pull());                        // a look that did not come from the focus (the page became visible, say)
  await env.clock.advance(30000);
  a.fire('focus');
  b.S.data.plans.libVersion = 9;
  b.S.save('plans');
  await env.clock.drive(b.S.flush());
  await env.clock.advance(40000);
  a.fire('focus');
  await env.clock.advance(1000);
  check(a.S.data.plans.libVersion === 9, 'a focus 30 seconds after a look does nothing, and the one 40 seconds later (a look is due by then) fetches', a.S.data.plans.libVersion);
  // a failing GitHub does not get one request per click into the window
  env.server.failStatus = 500;
  await env.clock.advance(120000);
  env.server.reset();
  for (let i = 0; i < 20; i++) { a.fire('focus'); await env.clock.advance(2000); }
  const failing = env.server.log.filter((r) => r.dev === 'A').length;
  check(failing >= 1 && failing <= 3, 'while GitHub is failing, twenty clicks into the window in 40 seconds make one look (and the timed retry), not twenty', failing);
  env.server.failStatus = 0;
  await env.clock.advance(600000);
  // offline or without a connection to GitHub the focus does nothing
  a.offline(true);
  env.server.reset();
  await env.clock.advance(120000);
  a.fire('focus');
  await env.clock.advance(1000);
  check(env.server.log.length === 0, 'offline: nothing is sent');
});

(async () => {
  const only = process.argv[2];
  const watchdog = setTimeout(() => { console.log('FAIL the test run hung (60 s)'); process.exit(1); }, 60000);
  for (const t of tests) {
    if (only && t.name.indexOf(only) < 0) continue;
    current = t.name;
    const clock = new Clock(START);
    try { await t.fn({ clock, server: new FakeGitHub(clock) }); }
    catch (e) { failures++; console.log('FAIL ' + t.name + ' :: threw ' + ((e && e.stack) || e)); }
  }
  clearTimeout(watchdog);
  console.log('\n' + checks + ' checks, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})();
