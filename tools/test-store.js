#!/usr/bin/env node
/*
 * tools/test-store.js — tests for js/store.js (window.CaliStore). No framework, no network, no real timers.
 *
 * Run:   node tools/test-store.js            every test
 *        node tools/test-store.js "09"       only tests whose name contains "09"
 *        node tools/test-store.js "38" --deep   test 38 with twenty times as many random histories (a few minutes)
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
// A stored plans / settings object without its bookkeeping ("_sync"), and the same without updatedAt as well.
const plain = (o) => { const c = copy(o); delete c._sync; return c; };
const content = (o) => { const c = plain(o); delete c.updatedAt; return c; };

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
  // close(): the page is gone (closed or reloaded). Its timers never fire again and its requests never come back,
  // as in a browser; without this the old page of a reopened device would go on retrying its writes for ever.
  const timers = new Set(), send = env.server.fetchFor(name);
  dev.close = () => { dev.closed = true; timers.forEach((id) => env.clock.clearTimeout(id)); timers.clear(); };
  Object.assign(S._hooks, {
    now: () => env.clock.now() + dev.skew,
    setTimeout: (fn, ms) => { const id = env.clock.setTimeout(() => { timers.delete(id); if (!dev.closed) fn(); }, ms); timers.add(id); return id; },
    clearTimeout: (id) => { timers.delete(id); env.clock.clearTimeout(id); },
    fetch: (url, init) => (dev.closed ? new Promise(() => {}) : send(url, init))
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
  dev.visibility('hidden');                           // closing the page: the store sends what it still can
  await env.clock.advance(0);
  dev.close();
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
// Reading a device's plan the way the app does, and GitHub's copy of plans / settings without its bookkeeping.
const onGitHub = (env, key) => plain(env.server.json(DIR + key + '.json'));
const home = (d) => d.L.programme(d.S.data.plans, 'home');
const dows = (d) => home(d).days.map((x) => x.dow).join('');           // the weekday of each plan day, first plan day first
const daySlots = (d, dayId) => home(d).days.find((x) => x.id === dayId).items.map((i) => i.slot).join(' ');
const item = (d, slot) => { const f = d.L.findItem(d.S.data.plans, slot); return f ? f.item : null; };
const exIn = (d, slot) => { const it = item(d, slot); return it ? it.exerciseId : null; };
const quiet = (devs) => devs.every((d) => d.S.status().pending === 0 && d.S.status().lastError === null);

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
  const file = env.server.json(DIR + 'settings.json'), fileKeys = Object.keys(file);
  check(env.server.text(DIR + 'settings.json') === JSON.stringify(file, null, 1) && same(plain(file), a.S.data.settings) && fileKeys[fileKeys.length - 1] === '_sync',
    'object files are JSON.stringify(obj, null, 1): the object as the app has it, then "_sync" (when each piece last changed)', fileKeys);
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

test('14 plans and settings: each piece ends on its own latest change, on both devices', async (env) => {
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
  const plans = { libVersion: 3, active: 'gym', programmes: { home: { id: 'home', days: [] } } };
  check(alike(content(a.S.data.plans), plans) && alike(content(b.S.data.plans), plans), 'plans: A changed the library version and the active programme last, B added a programme; both devices have all of it', [a.S.data.plans, b.S.data.plans]);
  const settings = { startedOn: '2026-06-01', goals: { 'pull-up': 8 }, pathLevels: {}, restSound: false, dismissed: {} };
  check(alike(content(a.S.data.settings), settings) && alike(content(b.S.data.settings), settings), 'settings: A\'s sound switch and goal and B\'s later start date are on both', [a.S.data.settings, b.S.data.settings]);
  check(alike(onGitHub(env, 'settings'), a.S.data.settings) && alike(onGitHub(env, 'plans'), a.S.data.plans) && alike(a.S.data.plans, b.S.data.plans) && alike(a.S.data.settings, b.S.data.settings),
    'and GitHub holds the same objects (with the same updatedAt as both devices)', [onGitHub(env, 'settings'), onGitHub(env, 'plans')]);
  check(a.S.data.settings === refs[0] && a.S.data.plans === refs[1], 'a merge replaces the contents of data.settings and data.plans in place, keeping the objects');
  check(a.changes.some((e) => e.source === 'remote' && e.keys.indexOf('settings') >= 0), 'and A was told about it with a change event');
  a.offline(true);
  b.offline(true);
  a.S.data.settings.dismissed.fromA = true;
  a.S.save('settings');
  b.S.data.settings.dismissed.fromB = true;
  b.S.save('settings');
  check(a.S.data.settings.updatedAt === b.S.data.settings.updatedAt, 'two saves at the same instant get the same updatedAt');
  a.offline(false);
  await env.clock.advance(100);
  b.offline(false);
  await env.clock.advance(100);
  await converge(env, [a, b]);
  check([a, b].every((d) => d.S.data.settings.dismissed.fromA === true && d.S.data.settings.dismissed.fromB === true), 'different pieces changed at the same instant: both devices keep both', [a.S.data.settings.dismissed, b.S.data.settings.dismissed]);
  // the same piece at the same instant: nothing says which is later, so a fixed rule picks one, the same one everywhere
  a.offline(true);
  b.offline(true);
  await env.clock.advance(1000);
  a.S.data.settings.startedOn = '2026-07-01';
  a.S.save('settings');
  b.S.data.settings.startedOn = '2026-08-01';
  b.S.save('settings');
  a.offline(false);
  await env.clock.advance(100);
  b.offline(false);
  await env.clock.advance(100);
  await converge(env, [a, b]);
  const tied = a.S.data.settings.startedOn;
  check((tied === '2026-07-01' || tied === '2026-08-01') && b.S.data.settings.startedOn === tied && onGitHub(env, 'settings').startedOn === tied,
    'the same piece changed at the same instant ends on one of the two values, the same on both devices and on GitHub', [tied, b.S.data.settings.startedOn, onGitHub(env, 'settings').startedOn]);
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
  // (without the time of the export and the bookkeeping: a replace dates every piece anew, see test 37)
  const strip = (e) => { const c = copy(e); delete c.exportedAt; c.data.plans = plain(c.data.plans); c.data.settings = plain(c.data.settings); return c; };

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
  // (plans and settings in two tabs: test 35)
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
      check(r.ok && ghTag === 'library seed' && b.S.data.plans.updatedAt > a.S.data.plans.updatedAt, 'plain save (documented): a normal save before the first pull claims "newest" for the pieces it changed, and those replace the synced ones', [ghTag]);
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
  // On data that is already synced, a stamp:false save (a repair or an upgrade the app makes by itself) is dated right
  // after the value it replaces: it reaches the other device and stays, whatever the two values are, and it still
  // loses to a change a person made, even one made earlier.
  env.server.files.clear();
  const e = await boot(env, 'E'), f = await boot(env, 'F');
  e.S.data.plans.libVersion = 1;
  e.S.data.plans.active = 'gym';
  e.S.save('plans');
  await converge(env, [e, f]);
  const arrived = [];
  for (const n of [2, 3, 4, 5, 6, 7]) {
    await env.clock.advance(60000);
    e.S.data.plans.libVersion = n;
    e.S.save('plans', { stamp: false });
    await env.clock.drive(e.S.flush());
    await wake(env, f);
    await wake(env, e);
    arrived.push([n, e.S.data.plans.libVersion, f.S.data.plans.libVersion]);
  }
  check(arrived.every((x) => x[1] === x[0] && x[2] === x[0]), 'a stamp:false save on synced data reaches the other device and stays (six values in a row)', arrived);
  f.offline(true);
  await env.clock.advance(60000);
  f.S.data.plans.libVersion = 50;                   // a person's change on F, not sent yet
  f.S.save('plans');
  await env.clock.advance(60000);
  e.S.data.plans.libVersion = 8;                    // a minute later the app on E repairs the same piece by itself
  e.S.save('plans', { stamp: false });
  await env.clock.drive(e.S.flush());
  f.offline(false);
  await env.clock.advance(5000);
  await converge(env, [e, f]);
  check(e.S.data.plans.libVersion === 50 && f.S.data.plans.libVersion === 50 && e.S.data.plans.active === 'gym', 'and it loses to a change a person made, even an earlier one that had not been sent yet', [e.S.data.plans.libVersion, f.S.data.plans.libVersion]);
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

/* ---------- plans and settings merge piece by piece (tests 26 to 35) ----------
   P = phone, C = computer. "Has not fetched" = the device has not looked at GitHub since the other one saved (a window
   left open and in view, a change made offline, a save within a minute of the last look). The cases named S02, S05a,
   S05e and S05f are the ones the reviews of 3 Dec 2026 reproduced with the whole-object rule. */

test('26 a week move and an unrelated plan edit on a device that had not fetched both survive', async (env) => {
  const p = await bootApp(env, 'P'), c = await bootApp(env, 'C');
  await converge(env, [p, c]);
  await env.clock.advance(60000);
  check(dows(p) === '1234560' && dows(c) === '1234560' && exIn(c, 'home-wed-3') === 'dip', 'both start with the default week: first session on Monday, dips on the push day', [dows(p), dows(c), exIn(c, 'home-wed-3')]);
  // S02: the phone moves the week to Sunday; the computer's window stays open and in view, so it does not look again
  p.L.setFirstDay(p.S.data.plans, 'home', 0);
  p.S.save('plans');
  await env.clock.drive(p.S.flush());
  await env.clock.advance(3 * 3600000);
  check(dows(c) === '1234560', 'three hours later the computer still shows the old week (it has not fetched)', dows(c));
  c.L.swapExercise(c.S.data.plans, 'home-wed-3', 'feet-elevated-push-up');
  c.S.save('plans');
  await env.clock.drive(c.S.flush());
  await wake(env, p);
  check(dows(p) === '0123456' && dows(c) === '0123456', 'the week stays moved on both devices', [dows(p), dows(c)]);
  check(exIn(p, 'home-wed-3') === 'feet-elevated-push-up' && exIn(c, 'home-wed-3') === 'feet-elevated-push-up', 'and both have the swapped exercise', [exIn(p, 'home-wed-3'), exIn(c, 'home-wed-3')]);
  check(alike(onGitHub(env, 'plans'), p.S.data.plans) && alike(p.S.data.plans, c.S.data.plans) && quiet([p, c]), 'GitHub and both devices hold the same plan, and nothing is left waiting', [p.S.status(), c.S.status()]);
  // a Reset on a device that has not heard of a second move: the programme goes back to its default, the week stays moved
  await env.clock.advance(60000);
  p.L.setFirstDay(p.S.data.plans, 'home', 2);
  p.S.save('plans');
  await env.clock.drive(p.S.flush());
  await env.clock.advance(3600000);
  c.L.resetProgramme(c.S.data.plans, 'home');
  c.S.save('plans');
  await env.clock.drive(c.S.flush());
  await wake(env, p);
  check(dows(p) === '2345601' && dows(c) === '2345601', 'a Reset on the other device does not put the week back', [dows(p), dows(c)]);
  check(exIn(p, 'home-wed-3') === 'dip' && exIn(c, 'home-wed-3') === 'dip' && alike(p.S.data.plans, c.S.data.plans), 'and the Reset itself arrives: the swapped exercise is the default one again', [exIn(p, 'home-wed-3'), exIn(c, 'home-wed-3')]);
});

test('27 a start date set on one device survives the small settings saves of the other', async (env) => {
  const p = await bootApp(env, 'P'), c = await bootApp(env, 'C');
  p.S.data.settings.startedOn = '2026-11-02';
  p.S.save('settings');
  await converge(env, [p, c]);
  // S05f, once for every kind of settings save: the phone sets a start date, then the computer, which has not fetched, saves something else
  const rounds = [
    ['2026-12-06', 'a hint dismissed on Today', (s) => { s.dismissed['today-golden:2026-12-03'] = true; }],
    ['2026-12-13', 'the rest timer sound switched off', (s) => { s.restSound = false; }],
    ['2026-12-20', 'a goal', (s) => { s.goals['pull-up'] = 8; }],
    ['2026-12-27', 'a skill level', (s) => { s.pathLevels['l-sit'] = 2; }]
  ];
  for (const [date, what, change] of rounds) {
    await env.clock.advance(60000);
    p.S.data.settings.startedOn = date;
    p.S.save('settings');
    await env.clock.drive(p.S.flush());
    await env.clock.advance(3600000);
    change(c.S.data.settings);
    c.S.save('settings');
    await env.clock.drive(c.S.flush());
    await wake(env, p);
    check(p.S.data.settings.startedOn === date && c.S.data.settings.startedOn === date && onGitHub(env, 'settings').startedOn === date, 'the start date ' + date + ' survives ' + what + ' saved on the other device',
      [p.S.data.settings.startedOn, c.S.data.settings.startedOn, onGitHub(env, 'settings').startedOn]);
  }
  const want = { startedOn: '2026-12-27', goals: { 'pull-up': 8 }, pathLevels: { 'l-sit': 2 }, restSound: false, dismissed: { 'today-golden:2026-12-03': true } };
  check(alike(content(p.S.data.settings), want) && alike(content(c.S.data.settings), want) && alike(content(onGitHub(env, 'settings')), want) && quiet([p, c]), 'and each of those saves is on both devices and on GitHub', [p.S.data.settings, c.S.data.settings]);
});

test('28 a week move made offline survives a later unrelated save on the other device', async (env) => {
  const p = await bootApp(env, 'P'), c = await bootApp(env, 'C');
  await converge(env, [p, c]);
  // S05a: poor signal on the phone
  p.offline(true);
  await env.clock.advance(1000);
  p.L.setFirstDay(p.S.data.plans, 'home', 0);
  p.S.save('plans');
  await env.clock.advance(600000);
  c.L.updateItem(c.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  c.S.save('plans');
  await env.clock.drive(c.S.flush());
  await env.clock.advance(600000);
  check(dows(c) === '1234560' && p.S.status().pending === 1, 'the move is still waiting on the phone when the computer saves a new target', [dows(c), p.S.status()]);
  p.offline(false);                                 // back online: the store fetches and sends by itself
  await env.clock.advance(5000);
  await wake(env, c);
  check(dows(p) === '0123456' && dows(c) === '0123456', 'the move made offline is on both devices', [dows(p), dows(c)]);
  check(item(p, 'home-tue-2').sets.join() === '5,5' && item(c, 'home-tue-2').sets.join() === '5,5', 'and so is the target saved later on the other device', [item(p, 'home-tue-2').sets, item(c, 'home-tue-2').sets]);
  check(alike(onGitHub(env, 'plans'), p.S.data.plans) && alike(p.S.data.plans, c.S.data.plans) && quiet([p, c]), 'GitHub and both devices hold the same plan');
});

test('29 the same piece changed on both devices ends on the later change, whatever else was saved after it', async (env) => {
  const a = await bootApp(env, 'A'), b = await bootApp(env, 'B');
  a.S.data.settings.goals.dip = 10;
  a.S.data.settings.goals['pull-up'] = 8;
  a.S.save('settings');
  await converge(env, [a, b]);
  // both offline; `earlier` runs a second before `later`, and `after` (another piece, on the first device) a second after that
  const apart = async (earlier, later, after) => {
    a.offline(true);
    b.offline(true);
    await env.clock.advance(60000);
    earlier();
    await env.clock.advance(1000);
    later();
    await env.clock.advance(1000);
    after();
    await env.clock.advance(1000);
  };
  const together = async (order) => {               // back online in that order, then until both have seen everything
    for (const d of order) { d.offline(false); await env.clock.advance(5000); }
    await converge(env, [a, b]);
  };
  const both = (f) => f(a) && f(b);
  const set = (d, key, f) => { f(d.S.data[key]); d.S.save(key); };

  await apart(() => set(a, 'settings', (s) => { s.startedOn = '2026-12-01'; }), () => set(b, 'settings', (s) => { s.startedOn = '2026-12-06'; }), () => set(a, 'settings', (s) => { s.restSound = false; }));
  await together([a, b]);
  check(both((d) => d.S.data.settings.startedOn === '2026-12-06' && d.S.data.settings.restSound === false) && onGitHub(env, 'settings').startedOn === '2026-12-06',
    'start date: the later date wins on both, and the sound switch saved after it on the other device is kept', [a.S.data.settings, b.S.data.settings]);

  await apart(() => set(a, 'settings', (s) => { s.startedOn = '2026-12-08'; }), () => set(b, 'settings', (s) => { s.startedOn = '2026-12-13'; }), () => set(a, 'settings', (s) => { s.goals.dip = 12; }));
  await together([b, a]);
  check(both((d) => d.S.data.settings.startedOn === '2026-12-13' && d.S.data.settings.goals.dip === 12), 'the same when the devices come back in the other order', [a.S.data.settings, b.S.data.settings]);

  await apart(() => { a.L.swapExercise(a.S.data.plans, 'home-wed-3', 'feet-elevated-push-up'); a.S.save('plans'); },
    () => { b.L.updateItem(b.S.data.plans, 'home-wed-3', { sets: [5, 5] }); b.S.save('plans'); },
    () => set(a, 'plans', (pl) => { pl.active = 'gym'; }));
  await together([a, b]);
  check(both((d) => exIn(d, 'home-wed-3') === 'dip' && item(d, 'home-wed-3').sets.join() === '5,5' && d.S.data.plans.active === 'gym'),
    'one exercise slot is one piece: the later edit of the slot wins as a whole (dips with the new target), and the programme switched after it is kept', [item(a, 'home-wed-3'), item(b, 'home-wed-3')]);

  await apart(() => { a.L.setFirstDay(a.S.data.plans, 'home', 0); a.S.save('plans'); },
    () => { b.L.setFirstDay(b.S.data.plans, 'home', 2); b.S.save('plans'); },
    () => { a.L.updateItem(a.S.data.plans, 'home-tue-2', { sets: [5, 5] }); a.S.save('plans'); });
  await together([b, a]);
  check(both((d) => dows(d) === '2345601' && item(d, 'home-tue-2').sets.join() === '5,5'), 'two moves of the week: the later one wins whole (never a mix of the two), and the target saved after it is kept', [dows(a), dows(b)]);

  await apart(() => set(a, 'settings', (s) => { s.goals.dip = 15; }), () => set(b, 'settings', (s) => { delete s.goals.dip; }), () => set(a, 'settings', (s) => { s.restSound = true; }));
  await together([a, b]);
  check(both((d) => !('dip' in d.S.data.settings.goals) && d.S.data.settings.restSound === true) && !('dip' in onGitHub(env, 'settings').goals), 'a goal changed on one device and removed later on the other: it is removed on both', [a.S.data.settings.goals, b.S.data.settings.goals]);

  await apart(() => set(a, 'settings', (s) => { delete s.goals['pull-up']; }), () => set(b, 'settings', (s) => { s.goals['pull-up'] = 9; }), () => set(a, 'settings', (s) => { s.restSound = false; }));
  await together([b, a]);
  check(both((d) => d.S.data.settings.goals['pull-up'] === 9 && d.S.data.settings.restSound === false), 'a goal removed on one device and changed later on the other: the change wins on both', [a.S.data.settings.goals, b.S.data.settings.goals]);

  // a device whose clock is two hours slow: what it changes after fetching still counts as later than what it fetched
  b.skew = -2 * 3600000;
  await env.clock.advance(60000);
  set(a, 'settings', (s) => { s.startedOn = '2027-01-10'; });
  await env.clock.drive(a.S.flush());
  await env.clock.advance(60000);
  await env.clock.drive(b.S.pull());
  set(b, 'settings', (s) => { s.startedOn = '2027-01-17'; });
  await env.clock.drive(b.S.flush());
  await env.clock.drive(a.S.pull());
  check(both((d) => d.S.data.settings.startedOn === '2027-01-17'), 'a device with a slow clock that changes a piece after fetching it still wins', [a.S.data.settings.startedOn, b.S.data.settings.startedOn]);
});

test('30 the start date the app fills in by itself never replaces a typed one, and still reaches the other device', async (env) => {
  // CaliApp.session.save fills in settings.startedOn at the first logged session and saves it with { stamp: false }
  const fill = (d, date) => { d.S.data.settings.startedOn = date; d.S.save('settings', { stamp: false }); };
  const p = await bootApp(env, 'P'), c = await bootApp(env, 'C');
  p.S.data.settings.startedOn = '2026-11-02';       // a date was set once and cleared again: both devices are in step, without a date
  p.S.save('settings');
  await env.clock.advance(1000);
  p.S.data.settings.startedOn = null;
  p.S.save('settings');
  await converge(env, [p, c]);
  await env.clock.advance(60000);
  p.S.data.settings.startedOn = '2026-12-06';       // S05e: typed on the phone
  p.S.save('settings');
  await env.clock.drive(p.S.flush());
  await env.clock.advance(3600000);
  fill(c, '2026-12-03');                            // an hour later the computer, which has not fetched, logs its first session
  await env.clock.drive(c.S.flush());
  await converge(env, [p, c]);
  check(p.S.data.settings.startedOn === '2026-12-06' && c.S.data.settings.startedOn === '2026-12-06' && onGitHub(env, 'settings').startedOn === '2026-12-06', 'the typed date stays, although the filled-in one was saved later',
    [p.S.data.settings.startedOn, c.S.data.settings.startedOn]);
  // nobody typed a date: the filled-in one reaches the other device
  await env.clock.advance(60000);
  p.S.data.settings.startedOn = null;
  p.S.save('settings');
  await converge(env, [p, c]);
  await env.clock.advance(60000);
  fill(c, '2026-12-10');
  await env.clock.drive(c.S.flush());
  await wake(env, p);
  check(p.S.data.settings.startedOn === '2026-12-10' && c.S.data.settings.startedOn === '2026-12-10' && onGitHub(env, 'settings').startedOn === '2026-12-10', 'with no typed date, the filled-in one reaches the other device',
    [p.S.data.settings.startedOn, c.S.data.settings.startedOn]);
  // two devices that never saved any settings (a first day with the app): the filled-in date arrives too and does not
  // flip back. Six dates, because an exact tie between "no date" and a date must go to the date whatever the date is.
  const stayed = [];
  let writes = 0;
  for (const date of ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']) {
    const sub = { clock: new Clock(START) };
    sub.server = new FakeGitHub(sub.clock);
    let d = await bootApp(sub, 'D'), e = await bootApp(sub, 'E');
    await converge(sub, [d, e]);
    fill(d, date);
    await sub.clock.drive(d.S.flush());
    await wake(sub, e);
    sub.server.reset();
    for (let i = 0; i < 3; i++) { await wake(sub, d); await wake(sub, e); d = await reopen(sub, d); e = await reopen(sub, e); }
    stayed.push([date, d.S.data.settings.startedOn, e.S.data.settings.startedOn]);
    writes += sub.server.count('PUT');
  }
  check(stayed.every((x) => x[1] === x[0] && x[2] === x[0]), 'on two devices with no settings saved yet the filled-in date arrives as well, and stays', stayed);
  check(writes === 0, 'without any further writes', writes);
});

test('31 plans and settings stored by the version before are taken over as they are, and nothing is sent', async (env) => {
  let p = await bootApp(env, 'P', null, { old: true }), c = await bootApp(env, 'C', null, { old: true });
  p.L.setFirstDay(p.S.data.plans, 'home', 0);
  p.L.removeItem(p.S.data.plans, 'home-mon-5');
  p.S.save('plans');
  p.S.data.settings.startedOn = '2026-12-06';
  p.S.data.settings.goals['pull-up'] = 8;
  p.S.save('settings');
  await converge(env, [p, c]);
  const had = { plans: copy(p.S.data.plans), settings: copy(p.S.data.settings), files: [env.server.text(DIR + 'plans.json'), env.server.text(DIR + 'settings.json')] };
  check(dows(c) === '0123456' && !item(c, 'home-mon-5') && c.S.data.settings.goals['pull-up'] === 8, 'two devices on the version before, in step: week moved, an exercise removed, a start date and a goal', [dows(c), daySlots(c, 'home-mon')]);
  await env.clock.advance(3600000);
  env.server.reset();
  p = await reopen(env, p, { old: false });         // both devices get the new version
  c = await reopen(env, c, { old: false });
  await wake(env, p);
  await wake(env, c);
  await converge(env, [p, c]);
  check(alike(p.S.data.plans, had.plans) && alike(c.S.data.plans, had.plans) && alike(p.S.data.settings, had.settings) && alike(c.S.data.settings, had.settings), 'after the update both devices show exactly what they had', [p.S.data.settings, c.S.data.settings]);
  check(env.server.count('PUT') === 0 && env.server.text(DIR + 'plans.json') === had.files[0] && env.server.text(DIR + 'settings.json') === had.files[1], 'and nothing was written to GitHub', env.server.trace('P').concat(env.server.trace('C')));
  // from the first change on, they merge piece by piece
  await env.clock.advance(60000);
  p.S.data.settings.startedOn = '2026-12-13';
  p.S.save('settings');
  await env.clock.drive(p.S.flush());
  await env.clock.advance(3600000);
  c.S.data.settings.restSound = false;              // the computer has not fetched
  c.S.save('settings');
  await env.clock.drive(c.S.flush());
  await wake(env, p);
  check([p, c].every((d) => d.S.data.settings.startedOn === '2026-12-13' && d.S.data.settings.restSound === false && d.S.data.settings.goals['pull-up'] === 8), 'the first changes after the update: both survive, next to what was there before', [p.S.data.settings, c.S.data.settings]);
  check(Array.from(p.storage.map.keys()).every((k) => k.indexOf('calilog_') === 0), 'the device stores nothing outside its own keys', Array.from(p.storage.map.keys()));
  // a new device comes with the default programmes: the removed exercise stays removed, and the device sends nothing
  env.server.reset();
  const n = await bootApp(env, 'N');
  check(!item(n, 'home-mon-5') && dows(n) === '0123456' && n.S.data.settings.goals['pull-up'] === 8 && alike(n.S.data.plans, p.S.data.plans), 'a new device takes the synced plan as it is (the exercise that was removed does not come back)', [daySlots(n, 'home-mon'), dows(n)]);
  check(env.server.count('PUT') === 0, 'and writes nothing', env.server.trace('N'));
  // a new device whose plan was edited before it ever connected adds that one edit and nothing else
  const m = await bootApp(env, 'M', null, { connect: false });
  await env.clock.advance(1000);
  m.L.swapExercise(m.S.data.plans, 'home-sat-3', 'dip');
  m.S.save('plans');
  await env.clock.drive(m.S.configure(CFG));
  await converge(env, [m, p, c]);
  check([m, p, c].every((d) => exIn(d, 'home-sat-3') === 'dip' && !item(d, 'home-mon-5') && dows(d) === '0123456'), 'a device edited before its first connection adds its edit; the synced week and the removed exercise stay as they were',
    [m, p, c].map((d) => [exIn(d, 'home-sat-3'), daySlots(d, 'home-mon'), dows(d)]));
});

test('32 one device still on the version before: what reached GitHub is kept on both, they settle, and nothing loops', async (env) => {
  let n = await bootApp(env, 'N', null, { old: true }), o = await bootApp(env, 'O', null, { old: true });
  n.S.data.settings.startedOn = '2026-11-02';
  n.S.save('settings');
  await converge(env, [n, o]);
  await env.clock.advance(3600000);
  n = await reopen(env, n, { old: false });         // N has the new version, O still the one before
  const both = (f) => f(n) && f(o);
  // 1. the first exchange: the old device has never received the new information
  await env.clock.advance(60000);
  n.S.data.settings.startedOn = '2026-12-06';
  n.S.save('settings');
  n.L.setFirstDay(n.S.data.plans, 'home', 0);
  n.S.save('plans');
  await env.clock.drive(n.S.flush());
  await env.clock.advance(3600000);
  o.S.data.settings.dismissed['today-golden:2026-12-03'] = true;       // the old device has not fetched: two whole-object saves
  o.S.save('settings');
  o.L.swapExercise(o.S.data.plans, 'home-wed-3', 'feet-elevated-push-up');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  check(onGitHub(env, 'settings').startedOn === '2026-11-02' && onGitHub(env, 'plans').programmes.home.days[0].dow === 1, 'the old device has put its whole copies on GitHub: for a moment the new start date and the moved week are gone there');
  env.server.reset();
  await wake(env, n);                               // the new device looks, merges and writes the result
  await wake(env, o);                               // the old device takes it
  check(both((d) => d.S.data.settings.startedOn === '2026-12-06' && d.S.data.settings.dismissed['today-golden:2026-12-03'] === true), 'settings: the start date set on the new device and the hint dismissed on the old one are on both', [n.S.data.settings, plain(o.S.data.settings)]);
  check(both((d) => dows(d) === '0123456' && exIn(d, 'home-wed-3') === 'feet-elevated-push-up'), 'plan: the week moved on the new device and the exercise swapped on the old one are on both', [dows(n), dows(o), exIn(n, 'home-wed-3'), exIn(o, 'home-wed-3')]);
  check(env.server.count('PUT', null, 'N') === 2 && env.server.count('PUT', null, 'O') === 0, 'that took one write per file from the new device and none from the old one', env.server.trace('N').concat(env.server.trace('O')));
  // 2. from now on the old device carries the new information along; its whole-object saves are still read piece by piece
  const received = env.server.json(DIR + 'settings.json')._sync;
  await env.clock.advance(60000);
  n.S.data.settings.goals['pull-up'] = 8;
  n.S.save('settings');
  await env.clock.drive(n.S.flush());
  await env.clock.advance(60000);
  o.S.data.settings.restSound = false;              // again without fetching first
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  check(onGitHub(env, 'settings').goals['pull-up'] === undefined && !!received && same(env.server.json(DIR + 'settings.json')._sync, received), 'the old device writes its whole settings again (the goal is gone from GitHub for a moment) and hands "_sync" back as it received it',
    env.server.json(DIR + 'settings.json'));
  await wake(env, n);
  await wake(env, o);
  check(both((d) => d.S.data.settings.goals['pull-up'] === 8 && d.S.data.settings.restSound === false && d.S.data.settings.startedOn === '2026-12-06' && d.S.data.settings.dismissed['today-golden:2026-12-03'] === true),
    'the goal from the new device and the sound switch from the old one are on both, with everything from before', [n.S.data.settings, plain(o.S.data.settings)]);
  // 3. a change the old device makes after it has fetched simply arrives, and the new device has nothing to write
  await env.clock.advance(60000);
  o.L.updateItem(o.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  env.server.reset();
  await wake(env, n);
  check(item(n, 'home-tue-2').sets.join() === '5,5' && dows(n) === '0123456' && exIn(n, 'home-wed-3') === 'feet-elevated-push-up', 'a target changed on the old device arrives on the new one, next to everything else', [item(n, 'home-tue-2').sets, dows(n)]);
  check(env.server.count('PUT') === 0, 'and the new device has no reason to write', env.server.trace('N'));
  // 4. the same piece on both: the later change wins across versions too
  await env.clock.advance(60000);
  n.S.data.settings.startedOn = '2026-12-13';
  n.S.save('settings');
  await env.clock.drive(n.S.flush());
  await env.clock.advance(60000);
  o.S.data.settings.startedOn = '2026-12-20';       // later, and without having fetched
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await wake(env, n);
  await wake(env, o);
  check(both((d) => d.S.data.settings.startedOn === '2026-12-20' && d.S.data.settings.goals['pull-up'] === 8), 'the same piece changed on both: the later change (made on the old device) wins', [n.S.data.settings.startedOn, o.S.data.settings.startedOn]);
  await env.clock.advance(60000);
  o.S.data.settings.startedOn = '2026-12-27';
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await env.clock.advance(60000);
  n.S.data.settings.startedOn = '2027-01-03';       // later, on the new device, which has not fetched
  n.S.save('settings');
  await env.clock.drive(n.S.flush());
  await wake(env, o);
  await wake(env, n);
  check(both((d) => d.S.data.settings.startedOn === '2027-01-03'), 'and the later change made on the new device wins as well', [n.S.data.settings.startedOn, o.S.data.settings.startedOn]);
  // a start date the new version fills in by itself (saved without raising updatedAt) still reaches the old device
  await env.clock.advance(60000);
  n.S.data.settings.startedOn = null;
  n.S.save('settings');
  await env.clock.drive(n.S.flush());
  await wake(env, o);
  await env.clock.advance(60000);
  n.S.data.settings.startedOn = '2027-01-10';
  n.S.save('settings', { stamp: false });
  await env.clock.drive(n.S.flush());
  await wake(env, o);
  check(both((d) => d.S.data.settings.startedOn === '2027-01-10'), 'a start date filled in on the new device reaches the old one too', [n.S.data.settings.startedOn, o.S.data.settings.startedOn]);
  // 5. hours of looking again and reopening: nothing is written
  env.server.reset();
  for (let i = 0; i < 4; i++) {
    await wake(env, n);
    await wake(env, o);
    n = await reopen(env, n);
    o = await reopen(env, o);
    await env.clock.advance(1800000);
  }
  check(env.server.count('PUT') === 0 && quiet([n, o]) && env.server.count('GET') > 0, 'four rounds of both devices looking again and being reopened write nothing', env.server.log.filter((r) => r.method === 'PUT').map((r) => r.dev + ' ' + r.path));
  check(alike(n.S.data.settings, plain(o.S.data.settings)) && alike(n.S.data.plans, plain(o.S.data.plans)), 'and both still hold the same plan and settings', [n.S.data.settings, plain(o.S.data.settings)]);
  // 6. the old device gets the new version at last: nothing changes, nothing is written, and the two merge piece by piece
  o = await reopen(env, o, { old: false });
  await converge(env, [n, o]);
  check(env.server.count('PUT') === 0 && alike(n.S.data.settings, o.S.data.settings) && alike(n.S.data.plans, o.S.data.plans) && !('_sync' in o.S.data.settings) && !('_sync' in o.S.data.plans), 'the update of the second device changes nothing and writes nothing', env.server.trace('O'));
  // 7. an old-version tab and a new-version tab on one storage (no GitHub)
  const st = new FakeStorage();
  const first = await bootApp(env, 'T1', st, { old: true, connect: false });
  first.S.data.settings.startedOn = '2026-11-02';
  first.S.save('settings');
  const tabOld = await bootApp(env, 'T2', st, { old: true, connect: false });
  const tabNew = await reopen(env, first, { old: false });
  const KEY = 'calilog_data_settings';
  await env.clock.advance(1000);
  tabNew.S.data.settings.startedOn = '2026-12-06';
  tabNew.S.save('settings');
  await env.clock.advance(1000);
  tabOld.S.data.settings.goals.dip = 12;            // before the old tab has heard of the new tab's save: a whole-object write
  tabOld.S.save('settings');
  tabNew.fire('storage', { key: KEY, newValue: st.map.get(KEY) });
  tabOld.fire('storage', { key: KEY, newValue: st.map.get(KEY) });
  const stored = JSON.parse(st.map.get(KEY));
  check([tabNew.S.data.settings, tabOld.S.data.settings, stored].every((s) => s.startedOn === '2026-12-06' && s.goals.dip === 12), 'two tabs, one of them still on the old version: the start date of the new tab and the goal of the old tab are in both and in storage',
    [tabNew.S.data.settings, plain(tabOld.S.data.settings), plain(stored)]);
});

test('33 devices with nothing new send nothing, however often they look', async (env) => {
  let p = await bootApp(env, 'P'), c = await bootApp(env, 'C');
  await converge(env, [p, c]);
  // a busy stretch on both: each changes its own pieces at the same moments, and both send on their own
  for (let i = 0; i < 5; i++) {
    await env.clock.advance(60000);
    p.S.data.settings.goals['goal-' + i] = i + 1;
    p.S.save('settings');
    p.L.updateItem(p.S.data.plans, 'home-tue-2', { sets: [i + 2, i + 2] });
    p.S.save('plans');
    c.S.data.settings.dismissed['hint-' + i] = true;
    c.S.save('settings');
    c.L.updateItem(c.S.data.plans, 'home-wed-2', { sets: [i + 2, i + 2] });
    c.S.save('plans');
    await env.clock.advance(10000);
  }
  await converge(env, [p, c]);
  const all = (d) => Object.keys(d.S.data.settings.goals).length === 5 && Object.keys(d.S.data.settings.dismissed).length === 5 && item(d, 'home-tue-2').sets[0] === 6 && item(d, 'home-wed-2').sets[0] === 6;
  check(all(p) && all(c) && alike(p.S.data.plans, c.S.data.plans) && alike(p.S.data.settings, c.S.data.settings) && alike(onGitHub(env, 'settings'), p.S.data.settings), 'after a busy stretch on both devices each has everything the other changed',
    [p.S.data.settings, c.S.data.settings, item(p, 'home-tue-2').sets, item(c, 'home-wed-2').sets]);
  env.server.reset();
  for (let i = 0; i < 6; i++) {
    await wake(env, p);
    await wake(env, c);
    p.fire('focus');
    c.fire('online');
    await env.clock.advance(5000);
    p = await reopen(env, p);
    c = await reopen(env, c);
    await env.clock.advance(1800000);
  }
  check(env.server.count('PUT') === 0 && quiet([p, c]), 'three hours of looking again, getting the focus, going online and reopening on both devices: not one write', env.server.log.filter((r) => r.method === 'PUT').map((r) => r.dev + ' ' + r.path));
  check(env.server.count('GET') > 10, '(they did look)', env.server.count('GET'));
  // a save that changes nothing, and a change put back before it was sent, send nothing either
  p.S.save('plans');
  p.S.save('settings');
  const sound = p.S.data.settings.restSound;
  p.S.data.settings.restSound = !sound;
  p.S.save('settings');
  await env.clock.advance(1000);
  p.S.data.settings.restSound = sound;
  p.S.save('settings');
  await env.clock.advance(60000);
  check(env.server.count('PUT') === 0 && p.S.status().pending === 0, 'nor does a save that changes nothing, or a change that was put back before it was sent', env.server.trace('P'));
});

test('34 the bookkeeping never gets in the way: odd data, removed pieces, failing storage, a damaged "_sync"', async (env) => {
  const a = await bootApp(env, 'A'), b = await bootApp(env, 'B');
  const protoOf = (o) => Object.getPrototypeOf(Object.getPrototypeOf(o));
  // a. data that is not shaped like the app's programmes travels and merges untouched
  const odd = {
    noIds: { id: 'noIds', days: [{ title: 'no id' }, { title: 'no id either' }] },
    twins: { id: 'twins', days: [{ id: 'd', items: [{ slot: 's', n: 1 }, { slot: 's', n: 2 }] }] },
    words: 'not a programme',
    bare: { id: 'bare', days: [{ id: 'only' }], slotSeq: { only: 3 }, extra: { deep: [1, { two: 2 }] } }
  };
  Object.assign(a.S.data.plans.programmes, copy(odd));
  a.S.save('plans');
  a.S.data.settings.goals['a/b~c'] = 5;
  a.S.data.settings.future = { x: 1 };
  a.S.save('settings');
  await converge(env, [a, b]);
  const oddOn = (d, want) => Object.keys(want).every((k) => alike(d.S.data.plans.programmes[k], want[k]));
  check(oddOn(b, odd) && b.S.data.settings.goals['a/b~c'] === 5 && alike(b.S.data.settings.future, { x: 1 }) && exIn(b, 'home-wed-3') === 'dip', 'programmes without day ids, with twin slots or that are plain text, odd goal names and unknown settings arrive as they are',
    [b.S.data.plans.programmes.noIds, b.S.data.plans.programmes.twins, b.S.data.plans.programmes.words, b.S.data.plans.programmes.bare, b.S.data.settings]);
  a.offline(true);
  b.offline(true);
  await env.clock.advance(1000);
  a.S.data.plans.programmes.bare.slotSeq.other = 1;
  a.S.save('plans');
  await env.clock.advance(1000);
  b.L.setFirstDay(b.S.data.plans, 'home', 0);
  b.S.save('plans');
  b.S.data.settings.goals.a = 1;
  b.S.save('settings');
  a.offline(false);
  b.offline(false);
  await env.clock.advance(5000);
  await converge(env, [a, b]);
  const merged = Object.assign(copy(odd), { bare: { id: 'bare', days: [{ id: 'only' }], slotSeq: { only: 3, other: 1 }, extra: { deep: [1, { two: 2 }] } } });
  check([a, b].every((d) => oddOn(d, merged) && dows(d) === '0123456' && d.S.data.settings.goals['a/b~c'] === 5 && d.S.data.settings.goals.a === 1), 'and they stay as they are when both devices then change other pieces',
    [a.S.data.plans.programmes.bare, b.S.data.plans.programmes.bare, dows(a), dows(b), a.S.data.settings.goals, b.S.data.settings.goals]);
  // the same value with its keys in another order is the same value: nothing to save, nothing to send
  const again = b.L.findItem(b.S.data.plans, 'home-tue-2'), turned = {};
  Object.keys(again.item).reverse().forEach((k) => { turned[k] = again.item[k]; });
  again.day.items[again.index] = turned;
  const uBefore = b.S.data.plans.updatedAt;
  b.S.save('plans');
  check(b.S.status().pending === 0 && b.S.data.plans.updatedAt === uBefore, 'an item whose keys are merely in another order is not a change', b.S.status());
  // b. "_sync" is written to storage and to GitHub; the data the app sees never has it
  const backupNow = a.S.exportAll();
  check(!('_sync' in a.S.data.plans) && !('_sync' in a.S.data.settings) && '_sync' in backupNow.data.plans && '_sync' in backupNow.data.settings, 'the app never sees "_sync"; a backup carries it, so that it can be merged in piece by piece later',
    [Object.keys(a.S.data.plans), Object.keys(backupNow.data.plans)]);
  check('_sync' in JSON.parse(a.storage.map.get('calilog_data_plans')) && '_sync' in env.server.json(DIR + 'plans.json') && '_sync' in env.server.json(DIR + 'settings.json'), 'it is in the stored text and in the files on GitHub');
  // c. a removed piece stays removed when a device that still had it saves something else; the note of the removal is dropped after 180 days
  a.S.data.settings.goals.old = 1;
  a.S.save('settings');
  await converge(env, [a, b]);
  b.offline(true);
  await env.clock.advance(1000);
  delete a.S.data.settings.goals.old;
  a.S.save('settings');
  await env.clock.drive(a.S.flush());
  await env.clock.advance(1000);
  b.S.data.settings.restSound = false;              // B still has the goal and saves something else
  b.S.save('settings');
  b.offline(false);
  await env.clock.advance(5000);
  await converge(env, [a, b]);
  check(!('old' in a.S.data.settings.goals) && !('old' in b.S.data.settings.goals) && !('old' in onGitHub(env, 'settings').goals) && a.S.data.settings.restSound === false, 'a removed goal stays removed when a device that still had it saves something else',
    [a.S.data.settings.goals, b.S.data.settings.goals]);
  check(env.server.text(DIR + 'settings.json').indexOf('goals/old') >= 0, 'the file keeps a note of when it was removed');
  await env.clock.advance(181 * DAY);
  a.S.data.settings.restSound = true;
  a.S.save('settings');
  await env.clock.drive(a.S.flush());
  check(env.server.text(DIR + 'settings.json').indexOf('goals/old') < 0 && a.S.status().pending === 0, 'after 180 days that note is dropped, so the file does not grow for ever');
  // d. a merge that cannot be written to storage still lands in memory
  await env.clock.drive(b.S.pull());
  b.S.data.settings.goals.late = 2;
  b.S.save('settings');
  await env.clock.drive(b.S.flush());
  a.storage.failSet = true;
  let threw = null;
  try { await env.clock.drive(a.S.pull()); } catch (e) { threw = e; }
  check(!threw && a.S.data.settings.goals.late === 2 && /not letting CaliLog save/.test(a.S.status().lastError || ''), 'a merge that cannot be written to storage still lands in memory, and the storage problem is reported', [threw && String(threw), a.S.status().lastError]);
  a.storage.failSet = false;
  a.S.save('settings');
  check(JSON.parse(a.storage.map.get('calilog_data_settings')).goals.late === 2 && a.S.status().lastError === null, 'once storage works again the merged settings are written', a.S.status().lastError);
  // e. a "_sync" that is damaged or made up, in a file on GitHub and in a backup
  const made = [
    '5', '"text"', '[]', 'null', '{"v":1}', '{"v":1,"f":"x"}', '{"v":2,"z":0,"f":{}}',
    '{"v":1,"z":99999999999999999,"f":{"__proto__":"9:ab","startedOn":"abc","goals/pull-up":"9e99:zz","restSound":[1,2],"dismissed/gone":"1e400:","pathLevels":"-5:x","goals/x":"99999999999999999:"}}'
  ];
  let fine = true;
  const seen = [];
  for (let i = 0; i < made.length; i++) {
    await env.clock.advance(1000);
    env.server.write(DIR + 'settings.json', '{"updatedAt":' + (env.clock.now() + 1) + ',"startedOn":"2027-01-0' + (i + 1) + '","goals":{"pull-up":' + (i + 1) + '},"_sync":' + made[i] + '}');
    let bad = null;
    try { await env.clock.drive(a.S.pull()); } catch (e) { bad = e; }
    const s = a.S.data.settings;
    const ok = !bad && s.startedOn === '2027-01-0' + (i + 1) && s.goals['pull-up'] === i + 1 && !('_sync' in s) && protoOf(s) === null && a.S.status().lastError === null;
    if (!ok) { fine = false; seen.push([made[i], bad && String(bad), copy(s), a.S.status().lastError]); }
  }
  check(fine && a.consoleErrors === 0, 'eight files with a damaged or made-up "_sync": each is read for what its values say, without an error', seen);
  a.S.data.settings.goals.x = 3;                    // the last file dated the removal of this goal, and everything not listed, in the far future
  a.S.data.settings.startedOn = '2027-02-01';
  a.S.save('settings');
  await env.clock.drive(a.S.flush());
  await env.clock.drive(a.S.pull());
  check(a.S.data.settings.goals.x === 3 && onGitHub(env, 'settings').goals.x === 3 && onGitHub(env, 'settings').startedOn === '2027-02-01' && a.S.status().pending === 0, 'and a piece dated in the far future can still be changed and synced');
  const written = env.server.json(DIR + 'settings.json')._sync, limit = env.clock.now() + DAY + 10;
  check(written.z <= limit && Object.keys(written.f).every((p) => Number(written.f[p].split(':')[0]) <= limit), 'no time this device writes is more than a day ahead, whatever it read', [written.z, written.f['goals/x']]);
  const backup = (mode, date) => a.S.importAll('{"app":"CaliLog","version":1,"data":{"settings":{"updatedAt":' + (env.clock.now() + 60000) + ',"startedOn":"' + date + '","_sync":{"v":1,"z":0,"f":{"__proto__":"1:a","startedOn":"5:zz"}}}}}', { mode });
  const r1 = backup('merge', '2027-03-01');
  const afterMerge = a.S.data.settings.startedOn;
  const r2 = backup('replace', '2027-04-01');
  check(r1.ok && afterMerge === '2027-03-01' && r2.ok && a.S.data.settings.startedOn === '2027-04-01' && !('_sync' in a.S.data.settings) && protoOf(a.S.data.settings) === null, 'a backup that carries a made-up "_sync" is imported for what its values say (merge and replace)', [r1, afterMerge, r2, a.S.data.settings]);
});

test('35 two tabs on one storage: plan and settings merge piece by piece', async (env) => {
  const st = new FakeStorage();
  const t1 = await bootApp(env, 'T1', st, { connect: false }), t2 = await bootApp(env, 'T2', st, { connect: false });
  const KEYS = ['calilog_data_settings', 'calilog_data_plans'];
  const tell = (tab) => KEYS.forEach((k) => tab.fire('storage', { key: k, newValue: st.map.get(k) }));
  const stored = (k) => JSON.parse(st.map.get(k));
  await env.clock.advance(1000);
  t2.S.data.settings.goals.dip = 12;
  t2.S.save('settings');
  t2.L.setFirstDay(t2.S.data.plans, 'home', 0);
  t2.S.save('plans');
  await env.clock.advance(1000);
  const n1 = t1.changes.length;
  t1.S.data.settings.restSound = false;             // before tab 1 has heard of tab 2's saves
  t1.S.save('settings');
  t1.L.swapExercise(t1.S.data.plans, 'home-wed-3', 'feet-elevated-push-up');
  t1.S.save('plans');
  check(t1.S.data.settings.goals.dip === 12 && t1.S.data.settings.restSound === false && dows(t1) === '0123456' && exIn(t1, 'home-wed-3') === 'feet-elevated-push-up', 'the tab that saves second keeps its own changes and takes in the other tab\'s',
    [t1.S.data.settings, dows(t1), exIn(t1, 'home-wed-3')]);
  check(t1.changes.length === n1 + 2 && t1.changes.slice(n1).every((e) => e.source === 'remote') && same(t1.changes.slice(n1).map((e) => e.keys[0]), ['settings', 'plans']), 'and announces what it took in', t1.changes.slice(n1));
  check(stored(KEYS[0]).goals.dip === 12 && stored(KEYS[0]).restSound === false && stored(KEYS[1]).programmes.home.days[0].dow === 0 && stored(KEYS[1]).programmes.home.days[2].items[2].exerciseId === 'feet-elevated-push-up', 'storage holds the changes of both tabs');
  tell(t2);
  check(t2.S.data.settings.restSound === false && t2.S.data.settings.goals.dip === 12 && exIn(t2, 'home-wed-3') === 'feet-elevated-push-up' && dows(t2) === '0123456', 'the first tab learns of the second one\'s changes from the storage event',
    [t2.S.data.settings, exIn(t2, 'home-wed-3'), dows(t2)]);
  // a whole copy with a later updatedAt and no "_sync" (what a tab on the version before writes) is taken as before
  await env.clock.advance(1000);
  const whole = copy(t1.S.data.settings);
  whole.goals.chin = 7;
  whole.updatedAt = env.clock.now();
  st.map.set(KEYS[0], JSON.stringify(whole));
  const n2 = t2.changes.length;
  tell(t2);
  check(t2.S.data.settings.goals.chin === 7 && t2.S.data.settings.goals.dip === 12 && t2.changes.length === n2 + 1 && stored(KEYS[0]).goals.chin === 7, 'a whole newer copy without "_sync" arriving in storage is taken in and announced', [t2.S.data.settings, t2.changes.slice(n2)]);
  const again = await reopen(env, t2);
  check(again.S.data.settings.goals.chin === 7 && again.S.data.settings.restSound === false && dows(again) === '0123456' && exIn(again, 'home-wed-3') === 'feet-elevated-push-up', 'and a reload shows all of it');
});

test('36 exercises added, removed and changed on both devices: every edit lands, in a sensible place', async (env) => {
  const a = await bootApp(env, 'A'), b = await bootApp(env, 'B');
  await converge(env, [a, b]);
  const apart = async (onA, onB) => {               // both offline; A edits a second before B; then both come back
    a.offline(true);
    b.offline(true);
    await env.clock.advance(60000);
    onA();
    a.S.save('plans');
    await env.clock.advance(1000);
    onB();
    b.S.save('plans');
    await env.clock.advance(1000);
    a.offline(false);
    await env.clock.advance(5000);
    b.offline(false);
    await env.clock.advance(5000);
    await converge(env, [a, b]);
  };
  const agree = () => alike(a.S.data.plans, b.S.data.plans) && alike(onGitHub(env, 'plans'), a.S.data.plans) && quiet([a, b]);
  check(daySlots(a, 'home-mon') === 'home-mon-1 home-mon-2 home-mon-3 home-mon-4 home-mon-5 home-mon-6 home-mon-7', 'the first plan day starts with its seven default items, the cool-down last', daySlots(a, 'home-mon'));
  // A adds an exercise to the first plan day; B, not knowing of it, removes another one from the same day
  let added = null;
  await apart(() => { added = a.L.addItem(a.S.data.plans, 'home', 'home-mon', 'dip'); }, () => { b.L.removeItem(b.S.data.plans, 'home-mon-5'); });
  const want = 'home-mon-1 home-mon-2 home-mon-3 home-mon-4 home-mon-6 home-mon-x1 home-mon-7';
  check(added && added.slot === 'home-mon-x1' && daySlots(a, 'home-mon') === want && daySlots(b, 'home-mon') === want && exIn(b, 'home-mon-x1') === 'dip', 'an exercise added on one device and another removed on the other: both happen, and the added one sits in front of the cool-down',
    [daySlots(a, 'home-mon'), daySlots(b, 'home-mon')]);
  check(agree() && home(b).slotSeq['home-mon'] === 1, 'both devices and GitHub hold the same plan (and the counter that keeps slot names from being reused)', [home(a).slotSeq, home(b).slotSeq]);
  check(/^0:/.test(env.server.json(DIR + 'plans.json')._sync.f['programmes/home/days/home-mon/items']), 'nobody reordered that day, and the file says so: the order of its items still has no time of its own',
    env.server.json(DIR + 'plans.json')._sync.f['programmes/home/days/home-mon/items']);
  // both add to different days
  await apart(() => { a.L.addItem(a.S.data.plans, 'home', 'home-tue', 'dip'); }, () => { b.L.addItem(b.S.data.plans, 'home', 'home-sat', 'chin-up'); });
  check([a, b].every((d) => exIn(d, 'home-tue-x1') === 'dip' && exIn(d, 'home-sat-x1') === 'chin-up' && daySlots(d, 'home-sat').split(' ').pop() === 'home-sat-x1') && agree(), 'exercises added to different days on the two devices are both there',
    [daySlots(a, 'home-tue'), daySlots(b, 'home-sat')]);
  // A removes an exercise; B, not knowing of it, changes its target a second later: the later edit keeps the exercise
  await apart(() => { a.L.removeItem(a.S.data.plans, 'home-wed-4'); }, () => { b.L.updateItem(b.S.data.plans, 'home-wed-4', { sets: [5, 5] }); });
  check([a, b].every((d) => !!item(d, 'home-wed-4') && item(d, 'home-wed-4').sets.join() === '5,5' && daySlots(d, 'home-wed').split(' ').length === 8) && agree(), 'an exercise removed on one device and changed later on the other is kept, with the change',
    [daySlots(a, 'home-wed'), daySlots(b, 'home-wed')]);
  // the other way round: changed first, removed later: it is removed
  await apart(() => { a.L.updateItem(a.S.data.plans, 'home-wed-5', { sets: [5, 5] }); }, () => { b.L.removeItem(b.S.data.plans, 'home-wed-5'); });
  check([a, b].every((d) => !item(d, 'home-wed-5')) && agree(), 'an exercise changed on one device and removed later on the other is removed', [daySlots(a, 'home-wed'), daySlots(b, 'home-wed')]);
  // the order of a day changed on one device while the other adds an exercise to it
  await apart(() => { a.L.moveItem(a.S.data.plans, 'home-fri-2', 1); }, () => { b.L.addItem(b.S.data.plans, 'home', 'home-fri', 'dip'); });
  check([a, b].every((d) => daySlots(d, 'home-fri') === 'home-fri-1 home-fri-3 home-fri-2 home-fri-4 home-fri-5 home-fri-6 home-fri-x1 home-fri-7') && agree(), 'a day reordered on one device and added to on the other keeps the new order and the added exercise',
    [daySlots(a, 'home-fri'), daySlots(b, 'home-fri')]);
  // known limit: both devices add an exercise to the SAME day before syncing. The app names both slots alike
  // (CaliLogic.addItem: <day>-x<n>), so there is one slot and the later add wins it; the devices still agree
  await apart(() => { a.L.addItem(a.S.data.plans, 'home', 'home-thu', 'dip'); }, () => { b.L.addItem(b.S.data.plans, 'home', 'home-thu', 'chin-up'); });
  check([a, b].every((d) => exIn(d, 'home-thu-x1') === 'chin-up' && daySlots(d, 'home-thu') === 'home-thu-1 home-thu-2 home-thu-3 home-thu-x1') && agree(), 'two exercises added to the same day at once share one slot name: the later one has it, on both devices',
    [daySlots(a, 'home-thu'), exIn(a, 'home-thu-x1'), exIn(b, 'home-thu-x1')]);
  env.server.reset();
  for (let i = 0; i < 3; i++) { await wake(env, a); await wake(env, b); }
  check(env.server.count('PUT') === 0, 'and after all that neither device has anything left to send', env.server.trace('A').concat(env.server.trace('B')));
});

test('37 a backup merged in updates and adds pieces, takes nothing away and claims nothing it did not change', async (env) => {
  const a = await bootApp(env, 'A'), b = await bootApp(env, 'B');
  a.S.data.settings.startedOn = '2026-12-06';
  a.S.data.settings.goals.dip = 10;
  a.S.save('settings');
  a.L.addItem(a.S.data.plans, 'home', 'home-mon', 'dip');
  a.S.save('plans');
  await converge(env, [a, b]);
  await env.clock.advance(60000);
  // a backup from elsewhere, newer than what is here: another start date, another goal, the default plan (no added exercise)
  const other = await bootApp(env, 'X', null, { connect: false });
  other.S.data.settings.startedOn = '2026-11-02';
  other.S.data.settings.goals['pull-up'] = 8;
  other.S.save('settings');
  other.L.updateItem(other.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  other.S.save('plans');
  const r = a.S.importAll(other.S.exportAll(), { mode: 'merge' });
  check(r.ok && a.S.data.settings.startedOn === '2026-11-02' && a.S.data.settings.goals['pull-up'] === 8 && item(a, 'home-tue-2').sets.join() === '5,5', 'merge: what the newer backup changed is taken (start date, a goal, a target)', [r, a.S.data.settings]);
  check(a.S.data.settings.goals.dip === 10 && exIn(a, 'home-mon-x1') === 'dip', 'merge: what this device has and the backup lacks stays (a goal, an added exercise)', [a.S.data.settings.goals, daySlots(a, 'home-mon')]);
  await converge(env, [a, b]);
  check(alike(a.S.data.settings, b.S.data.settings) && alike(a.S.data.plans, b.S.data.plans) && b.S.data.settings.goals['pull-up'] === 8 && b.S.data.settings.goals.dip === 10, 'and the other device ends up with the same');
  // merging this device's own backup changes nothing, and does not make its pieces look newer than they are:
  // a change the other device made earlier, and has not sent yet, still arrives
  b.offline(true);
  await env.clock.advance(60000);
  b.S.data.settings.restSound = false;
  b.S.save('settings');
  await env.clock.advance(60000);
  a.S.data.settings.goals.dip = 12;
  a.S.save('settings');
  await env.clock.drive(a.S.flush());
  await env.clock.advance(60000);
  const nChanges = a.changes.length;
  const own = a.S.importAll(a.S.exportAll(), { mode: 'merge' });
  check(own.ok && /Nothing changed/.test(own.message) && a.changes.length === nChanges, 'merging the device\'s own backup changes nothing', own);
  const bare = a.S.exportAll();                     // the same backup as the version before made it: without the time of each piece
  bare.data.plans = plain(bare.data.plans);
  bare.data.settings = plain(bare.data.settings);
  const ownBare = a.S.importAll(bare, { mode: 'merge' });
  check(ownBare.ok && /Nothing changed/.test(ownBare.message) && a.changes.length === nChanges, 'nor does the same backup in the form the version before wrote', ownBare);
  b.offline(false);
  await env.clock.advance(5000);
  await converge(env, [a, b]);
  check([a, b].every((d) => d.S.data.settings.restSound === false && d.S.data.settings.goals.dip === 12), 'and a change made earlier on the other device still arrives afterwards', [a.S.data.settings, b.S.data.settings]);
  // a backup made before a change from the other device arrived does not undo that change when it is merged in later
  b.offline(true);
  await env.clock.advance(60000);
  b.L.updateItem(b.S.data.plans, 'home-wed-2', { sets: [9, 9] });     // the phone, offline
  b.S.save('plans');
  await env.clock.advance(60000);
  a.S.data.plans.active = 'gym';                    // the computer saves something else, then makes a backup
  a.S.save('plans');
  const early = a.S.exportAll();
  b.offline(false);
  await env.clock.advance(5000);
  await converge(env, [a, b]);
  await env.clock.advance(60000);
  const later = a.S.importAll(early, { mode: 'merge' });
  await converge(env, [a, b]);
  check(later.ok && [a, b].every((d) => item(d, 'home-wed-2').sets.join() === '9,9' && d.S.data.plans.active === 'gym'), 'a backup made before the other device\'s change arrived does not undo that change when it is merged in',
    [later, item(a, 'home-wed-2').sets, item(b, 'home-wed-2').sets]);
  // replace is the opposite: the device ends up exactly like the file, and so does the other device
  const file = other.S.exportAll();
  const rep = a.S.importAll(file, { mode: 'replace' });
  await converge(env, [a, b]);
  check(rep.ok && [a, b].every((d) => alike(content(d.S.data.settings), content(file.data.settings)) && alike(content(d.S.data.plans), content(file.data.plans))), 'replace: both devices end up exactly like the file (the goal and the added exercise that were only here are gone)',
    [a.S.data.settings, b.S.data.settings, daySlots(b, 'home-mon')]);
});

test('38 random edits on three devices always end in the same plan and settings everywhere, and then in silence', async () => {
  let seed = 20261203;
  const rnd = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 4294967296 * n); };
  const pick = (list) => list[rnd(list.length)];
  const EX = ['dip', 'chin-up', 'pull-up', 'diamond-push-up', 'feet-elevated-push-up', 'pike-push-up'];
  const DAYS = ['home-mon', 'home-tue', 'home-wed', 'home-thu', 'home-fri', 'home-sat'];
  const work = (d) => home(d).days.reduce((list, day) => list.concat((day.items || []).filter((i) => i && !('routine' in i)).map((i) => i.slot)), []);
  // what the screens do to the plan and the settings (CaliLogic's own functions), each followed by a save
  const EDITS = [
    ['plans', (d) => { d.L.setFirstDay(d.S.data.plans, 'home', rnd(7)); }],
    ['plans', (d) => { const s = work(d); if (s.length) d.L.swapExercise(d.S.data.plans, pick(s), pick(EX)); }],
    ['plans', (d) => { const s = work(d); if (s.length) d.L.updateItem(d.S.data.plans, pick(s), { sets: [1 + rnd(5), 6] }); }],
    ['plans', (d) => { d.L.addItem(d.S.data.plans, 'home', pick(DAYS), pick(EX)); }],
    ['plans', (d) => { const s = work(d); if (s.length > 6) d.L.removeItem(d.S.data.plans, pick(s)); }],
    ['plans', (d) => { const s = work(d); if (s.length) d.L.moveItem(d.S.data.plans, pick(s), rnd(2) ? 1 : -1); }],
    ['plans', (d) => { d.S.data.plans.active = rnd(2) ? 'gym' : 'home'; }],
    ['plans', (d) => { if (rnd(4) === 0) d.L.resetProgramme(d.S.data.plans, 'home'); }],
    ['settings', (d) => { d.S.data.settings.startedOn = rnd(5) === 0 ? null : '2026-12-' + (10 + rnd(18)); }],
    ['settings', (d) => { const g = 'goal-' + rnd(4); if (rnd(3) === 0) delete d.S.data.settings.goals[g]; else d.S.data.settings.goals[g] = 1 + rnd(20); }],
    ['settings', (d) => { d.S.data.settings.dismissed['hint-' + rnd(6)] = true; }],
    ['settings', (d) => { d.S.data.settings.restSound = rnd(2) === 0; }],
    ['settings', (d) => { d.S.data.settings.pathLevels['path-' + rnd(3)] = rnd(5); }],
    ['settings', (d) => { if (!d.S.data.settings.startedOn) d.S.data.settings.startedOn = '2026-12-0' + (1 + rnd(9)); }, { stamp: false }]
  ];
  const wellFormed = (d) => {
    const days = home(d).days, week = days.map((x) => x.dow).slice().sort().join('');
    return week === '0123456' && days.every((day) => new Set(day.items.map((i) => i.slot)).size === day.items.length);
  };
  const run = async (olds) => {
    const sub = { clock: new Clock(START) };
    sub.server = new FakeGitHub(sub.clock);
    const devs = [];
    for (const name of ['A', 'B', 'C']) devs.push(await bootApp(sub, name, null, { old: olds.indexOf(name) >= 0 }));
    const off = new Set();
    const steps = 30 + rnd(30);
    for (let i = 0; i < steps; i++) {
      const at = rnd(devs.length), d = devs[at], r = rnd(100);
      // With an old device in the group no two saves share a moment: the version before cannot settle two saves of the
      // same millisecond (its documented tie rule: each device keeps its own copy until its next save).
      if (olds.length) await sub.clock.advance(10 + rnd(50));
      if (r < 55) { const e = pick(EDITS); e[1](d); d.S.save(e[0], d.old ? undefined : e[2]); }   // (the app of the version before saves the filled-in start date like any change)
      else if (r < 65) { if (off.has(at)) off.delete(at); else off.add(at); d.offline(off.has(at)); }
      else if (r < 85) await sub.clock.advance(pick([0, 1, 700, 5000, 90000]));
      else if (r < 93) await wake(sub, d);
      else if (!off.has(at)) devs[at] = await reopen(sub, d, d.old && rnd(3) === 0 ? { old: false } : undefined);   // now and then an old device comes back updated
    }
    await sub.clock.advance(1000);
    devs.forEach((d, i) => { if (off.has(i)) d.offline(false); });
    await sub.clock.advance(10000);
    // (the content, not updatedAt: a device that set a piece to the value the others already had has nothing to
    // send, and keeps the later time of its own save to itself until it matters)
    const view = (d) => [content(d.S.data.plans), content(d.S.data.settings)];
    const agreed = () => devs.every((d) => alike(view(d), view(devs[0]))) && alike([content(onGitHub(sub, 'plans')), content(onGitHub(sub, 'settings'))], view(devs[0])) && devs.every((d) => d.S.status().pending === 0);
    let rounds = 0;
    while (rounds < 8 && !(rounds >= 2 && agreed())) { rounds++; for (const d of devs) await wake(sub, d); }
    const settled = agreed();
    sub.server.reset();
    for (let i = 0; i < 3; i++) for (const d of devs) await wake(sub, d);
    const silent = sub.server.count('PUT') === 0;
    const sound = devs.every(wellFormed) && devs.every((d) => d.consoleErrors === 0 && d.S.status().lastError === null);
    return settled && silent && sound ? null : { olds: olds, settled: settled, silent: silent, sound: sound, rounds: rounds, puts: sub.server.log.filter((x) => x.method === 'PUT').map((x) => x.dev + ' ' + x.path).slice(0, 6),
      week: devs.map((d) => home(d).days.map((x) => x.dow).join('')), errors: devs.map((d) => d.S.status().lastError) };
  };
  // 10 + 8 histories by default; "--deep" runs twenty times as many (a few minutes, so without the watchdog)
  const scale = process.argv.indexOf('--deep') >= 0 ? 20 : 1;
  if (scale > 1) clearTimeout(watchdog);
  const failed = [];
  for (let i = 0; i < 10 * scale; i++) { const before = seed, bad = await run([]); if (bad) failed.push(Object.assign({ run: i, seed: before }, bad)); }
  check(failed.length === 0, (10 * scale) + ' random histories on three devices: every device and GitHub end with the same plan and settings, a whole week, no error, and nothing more to send', failed.slice(0, 3));
  const mixed = [];
  for (let i = 0; i < 8 * scale; i++) { const before = seed, bad = await run(i % 4 === 3 ? ['B', 'C'] : ['C']); if (bad) mixed.push(Object.assign({ run: i, seed: before }, bad)); }
  check(mixed.length === 0, (8 * scale) + ' random histories with one or two of the devices still on the version before: the same', mixed.slice(0, 3));
});

/* Tests 39 and 40 come from the independent review of 3 Dec 2026 (the reviewers' own scenarios R1, R1b, R1c, R3, R4c,
   R7b, R11, R12b and E1, E1b are the ones repeated here). */
const world = () => { const sub = { clock: new Clock(START) }; sub.server = new FakeGitHub(sub.clock); return sub; };
// N has the new version and has written once, so GitHub's files carry "_sync"; O, on the version before, has fetched them.
async function oldNextToNew(env) {
  let n = await bootApp(env, 'N', null, { old: true });
  const o = await bootApp(env, 'O', null, { old: true });
  n.S.data.settings.startedOn = '2026-11-02';
  n.S.save('settings');
  await converge(env, [n, o]);
  await env.clock.advance(3600000);
  n = await reopen(env, n, { old: false });
  await env.clock.advance(60000);
  n.S.data.settings.goals['pull-up'] = 8;
  n.S.save('settings');
  n.L.updateItem(n.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  n.S.save('plans');
  await env.clock.drive(n.S.flush());
  await wake(env, o);
  return { n, o };
}

test('39 an old-version device: a change put back, Reset, a removal, an added exercise; and a device that updates with something unsent', async () => {
  const settle = async (env, a, b) => { for (let i = 0; i < 3; i++) { await wake(env, a); await wake(env, b); } };
  // a. a setting changed on the old device, seen by the new one, then put back on the old device: the later change wins
  let env = world(), pair = await oldNextToNew(env), n = pair.n, o = pair.o;
  check('_sync' in o.S.data.settings && o.S.data.settings.goals['pull-up'] === 8, 'the old device holds the new device\'s copy, "_sync" included, as an unknown key');
  await env.clock.advance(60000);
  o.S.data.settings.restSound = false;
  o.S.save('settings');
  o.S.data.plans.active = 'gym';
  o.S.save('plans');
  o.L.swapExercise(o.S.data.plans, 'home-wed-3', 'chin-up');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  env.server.reset();
  await wake(env, n);
  check(n.S.data.settings.restSound === false && n.S.data.plans.active === 'gym' && exIn(n, 'home-wed-3') === 'chin-up' && env.server.count('PUT', null, 'N') === 0, 'the new device takes three changes made on the old one, and has nothing to write', env.server.trace('N'));
  await env.clock.advance(600000);
  o.S.data.settings.restSound = true;               // put back
  o.S.save('settings');
  o.S.data.plans.active = 'home';                   // switched back
  o.S.save('plans');
  o.L.resetProgramme(o.S.data.plans, 'home');       // and the programme reset to its default
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check([n, o].every((d) => d.S.data.settings.restSound === true) && onGitHub(env, 'settings').restSound === true, 'the sound switched back on the old device stays switched back on both', [n.S.data.settings.restSound, o.S.data.settings.restSound]);
  check([n, o].every((d) => d.S.data.plans.active === 'home'), 'the programme chosen last on the old device is the active one on both', [n.S.data.plans.active, o.S.data.plans.active]);
  check([n, o].every((d) => exIn(d, 'home-wed-3') === 'dip' && item(d, 'home-tue-2').sets.join() === '4,4'), 'after Reset on the old device the default programme is back on both', [exIn(n, 'home-wed-3'), exIn(o, 'home-wed-3'), item(n, 'home-tue-2').sets]);
  check(n.S.data.settings.goals['pull-up'] === 8 && n.S.data.settings.startedOn === '2026-11-02', 'and nothing else changed', n.S.data.settings);
  // b. an exercise removed on the old device is removed on the new one
  env = world(); pair = await oldNextToNew(env); n = pair.n; o = pair.o;
  await env.clock.advance(60000);
  o.L.removeItem(o.S.data.plans, 'home-mon-5');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check(!item(n, 'home-mon-5') && !item(o, 'home-mon-5') && item(n, 'home-tue-2').sets.join() === '5,5', 'an exercise removed on the old device is gone on both', [daySlots(n, 'home-mon'), daySlots(o, 'home-mon')]);
  // b2. the new device reorders a day; the old one, not having fetched, removes an exercise from it (and one more
  //     from another day, together with one it adds there): the order is kept, and the exercises come and go
  env = world(); pair = await oldNextToNew(env); n = pair.n; o = pair.o;
  await env.clock.advance(60000);
  n.L.moveItem(n.S.data.plans, 'home-fri-2', 1);
  n.S.save('plans');
  n.L.moveItem(n.S.data.plans, 'home-sat-2', 1);
  n.S.save('plans');
  await env.clock.drive(n.S.flush());
  const reordered = [daySlots(n, 'home-fri'), daySlots(n, 'home-sat')];
  await env.clock.advance(600000);
  o.L.removeItem(o.S.data.plans, 'home-fri-5');
  o.S.save('plans');
  o.L.removeItem(o.S.data.plans, 'home-sat-4');
  o.L.removeItem(o.S.data.plans, 'home-sat-5');
  o.L.addItem(o.S.data.plans, 'home', 'home-sat', 'dip');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check(reordered[0] === 'home-fri-1 home-fri-3 home-fri-2 home-fri-4 home-fri-5 home-fri-6 home-fri-7' && [n, o].every((d) => daySlots(d, 'home-fri') === 'home-fri-1 home-fri-3 home-fri-2 home-fri-4 home-fri-6 home-fri-7'),
    'a day reordered on the new device keeps its order when the old device removes an exercise from it', [reordered[0], daySlots(n, 'home-fri'), daySlots(o, 'home-fri')]);
  const sat = reordered[1].split(' ').filter((s) => s !== 'home-sat-4' && s !== 'home-sat-5');
  check([n, o].every((d) => daySlots(d, 'home-sat').split(' ').filter((s) => s !== 'home-sat-x1').join(' ') === sat.join(' ') && exIn(d, 'home-sat-x1') === 'dip' && !item(d, 'home-sat-4') && !item(d, 'home-sat-5')),
    'and so does a day that lost two exercises and gained one there', [reordered[1], daySlots(n, 'home-sat'), daySlots(o, 'home-sat')]);
  // c. the new device reorders a day; the old one, not having fetched, adds an exercise to it: both are kept
  env = world(); pair = await oldNextToNew(env); n = pair.n; o = pair.o;
  await env.clock.advance(60000);
  n.L.moveItem(n.S.data.plans, 'home-fri-2', 1);
  n.S.save('plans');
  await env.clock.drive(n.S.flush());
  await env.clock.advance(600000);
  o.L.addItem(o.S.data.plans, 'home', 'home-fri', 'dip');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check([n, o].every((d) => daySlots(d, 'home-fri') === 'home-fri-1 home-fri-3 home-fri-2 home-fri-4 home-fri-5 home-fri-6 home-fri-x1 home-fri-7'), 'a day reordered on the new device keeps its order when the old device adds an exercise to it', [daySlots(n, 'home-fri'), daySlots(o, 'home-fri')]);
  await env.clock.advance(60000);
  n.L.moveItem(n.S.data.plans, 'home-fri-4', 1);    // the new device reorders again; the old one, again without fetching, adds a second exercise
  n.S.save('plans');
  await env.clock.drive(n.S.flush());
  await env.clock.advance(60000);
  o.L.addItem(o.S.data.plans, 'home', 'home-fri', 'chin-up');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check([n, o].every((d) => daySlots(d, 'home-fri') === 'home-fri-1 home-fri-3 home-fri-2 home-fri-5 home-fri-4 home-fri-6 home-fri-x1 home-fri-x2 home-fri-7'), 'and again when both happen a second time', [daySlots(n, 'home-fri'), daySlots(o, 'home-fri')]);
  // c1. the same when the old device had saved something else just before: the new device then tells what the old one
  //     changed by comparing its copy with the one before it, and an added exercise is still not a reordering
  env = world(); pair = await oldNextToNew(env); n = pair.n; o = pair.o;
  await env.clock.advance(60000);
  o.L.swapExercise(o.S.data.plans, 'home-wed-3', 'chin-up');
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  env.server.reset();
  await wake(env, n);                               // the new device takes it, has nothing to write, and remembers that copy
  check(exIn(n, 'home-wed-3') === 'chin-up' && env.server.count('PUT', null, 'N') === 0, 'the new device takes a first change of the old device and writes nothing', env.server.trace('N'));
  await env.clock.advance(60000);
  n.L.moveItem(n.S.data.plans, 'home-fri-2', 1);
  n.S.save('plans');
  await env.clock.drive(n.S.flush());
  await env.clock.advance(600000);
  o.L.addItem(o.S.data.plans, 'home', 'home-fri', 'dip');      // the old device has not fetched the new order
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check([n, o].every((d) => daySlots(d, 'home-fri') === 'home-fri-1 home-fri-3 home-fri-2 home-fri-4 home-fri-5 home-fri-6 home-fri-x1 home-fri-7' && exIn(d, 'home-wed-3') === 'chin-up'),
    'the reordered day keeps its order here too, with the added exercise in it and the earlier change next to it', [daySlots(n, 'home-fri'), daySlots(o, 'home-fri'), exIn(n, 'home-wed-3')]);
  // c4. the old device adds an exercise AND moves it up before the new device looks: that is a reordering, and the
  //     place it gave the exercise is kept on both
  env = world(); pair = await oldNextToNew(env); n = pair.n; o = pair.o;
  await env.clock.advance(60000);
  o.L.addItem(o.S.data.plans, 'home', 'home-fri', 'dip');
  for (let i = 0; i < 3; i++) o.L.moveItem(o.S.data.plans, 'home-fri-x1', -1);
  o.S.save('plans');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check([n, o].every((d) => daySlots(d, 'home-fri') === 'home-fri-1 home-fri-2 home-fri-3 home-fri-x1 home-fri-4 home-fri-5 home-fri-6 home-fri-7'), 'an exercise the old device added and moved up stays where it was put, on both', [daySlots(n, 'home-fri'), daySlots(o, 'home-fri')]);
  // c2. an old device that has never received "_sync" (the new device has had nothing to send): two changes in a row,
  //     the second putting the first back; each is compared with the old device's copy before it
  env = world();
  n = await bootApp(env, 'N', null, { old: true }); o = await bootApp(env, 'O', null, { old: true });
  n.S.data.settings.goals.dip = 5;
  n.S.save('settings');
  await converge(env, [n, o]);
  await env.clock.advance(3600000);
  n = await reopen(env, n, { old: false });
  await env.clock.advance(60000);
  o.S.data.settings.restSound = false;
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  env.server.reset();
  await wake(env, n);
  n = await reopen(env, n);                         // (what the store remembers of that copy must survive the page being reopened)
  check(n.S.data.settings.restSound === false && env.server.count('PUT') === 0 && !('_sync' in o.S.data.settings), 'the new device takes the first change and writes nothing, so the old device still has no "_sync"', env.server.trace('N'));
  await env.clock.advance(600000);
  o.S.data.settings.restSound = true;
  o.S.save('settings');
  delete o.S.data.settings.goals.dip;
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await settle(env, n, o);
  check([n, o].every((d) => d.S.data.settings.restSound === true && !('dip' in d.S.data.settings.goals)), 'the change put back and a goal removed on an old device that never had "_sync" arrive too', [n.S.data.settings, plain(o.S.data.settings)]);
  // c3. the copy the store remembers follows the old device also when a copy of it brings nothing new: the old device
  //     switches the sound off and on again, and the new device had switched it back on itself before it looked
  env = world();
  n = await bootApp(env, 'N', null, { old: true }); o = await bootApp(env, 'O', null, { old: true });
  n.S.data.settings.goals.dip = 5;
  n.S.save('settings');
  await converge(env, [n, o]);
  await env.clock.advance(3600000);
  n = await reopen(env, n, { old: false });
  await env.clock.advance(60000);
  o.S.data.settings.restSound = false;
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await wake(env, n);
  await env.clock.advance(60000);
  o.S.data.settings.restSound = true;
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await env.clock.advance(60000);
  const written = env.server.commits.length;
  n.S.data.settings.restSound = true;               // the same change, made here before this device has looked again
  n.S.save('settings');
  await env.clock.drive(n.S.flush());
  check(n.S.data.settings.restSound === true && env.server.commits.length === written && quiet([n]), 'a copy of the old device that brings nothing new: nothing changes, and GitHub\'s file is left as it is', env.server.trace('N'));
  n.offline(true);                                  // the page is closed right then, and next opened without a connection
  n.close();
  n = await reload(env, n, false);
  seedPlans(n);
  await env.clock.advance(60000);
  n.S.data.settings.restSound = false;              // there the new device switches the sound off
  n.S.save('settings');
  await env.clock.advance(60000);
  o.S.data.settings.goals.dip = 6;                  // later the old device, which has not fetched, changes a goal
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await env.clock.advance(60000);
  n.offline(false);
  await env.clock.advance(10000);
  await settle(env, n, o);
  check([n, o].every((d) => d.S.data.settings.restSound === false && d.S.data.settings.goals.dip === 6), 'afterwards a change on each side is still told apart: the sound switched off on the new device and the goal changed on the old one are on both', [n.S.data.settings, plain(o.S.data.settings)]);
  // d. settings that nobody had saved before the update: the first save on each side is kept
  env = world();
  n = await bootApp(env, 'N', null, { old: true }); o = await bootApp(env, 'O', null, { old: true });
  await converge(env, [n, o]);
  o.offline(true);
  await env.clock.advance(3600000);
  n = await reopen(env, n, { old: false });
  await env.clock.advance(60000);
  n.S.data.settings.goals.dip = 9;
  n.S.save('settings');
  await env.clock.drive(n.S.flush());
  n = await reopen(env, n);                         // (the page is reopened: what the store remembers must survive that)
  await env.clock.advance(3600000);
  o.S.data.settings.restSound = false;              // the old device, which has not fetched, saves its first setting
  o.S.save('settings');
  o.offline(false);
  await env.clock.advance(10000);
  await settle(env, n, o);
  check([n, o].every((d) => d.S.data.settings.goals.dip === 9 && d.S.data.settings.restSound === false), 'settings nobody had saved before: the first save on the new device and the first on the old one are both kept', [n.S.data.settings, plain(o.S.data.settings)]);
  // e. a device that takes the update while a change made on the old version is still unsent: what the other device
  //    (already updated) sent since that device was last in step is kept, and so is the unsent change
  env = world();
  let m = await bootApp(env, 'M', null, { old: true }), p = await bootApp(env, 'P', null, { old: true });
  await converge(env, [m, p]);
  await env.clock.advance(3600000);
  m = await reopen(env, m, { old: false });
  p.offline(true);
  await env.clock.advance(60000);
  m.S.data.settings.goals.dip = 9;
  m.S.save('settings');
  m.L.setFirstDay(m.S.data.plans, 'home', 0);
  m.S.save('plans');
  await env.clock.drive(m.S.flush());
  await env.clock.advance(600000);
  p.S.data.settings.restSound = false;              // still on the old version, offline: unsent
  p.S.save('settings');
  p.L.swapExercise(p.S.data.plans, 'home-wed-3', 'chin-up');
  p.S.save('plans');
  p.close();
  p = await reload(env, p, false, { old: false });  // the app comes back updated, before the device is online again
  seedPlans(p);
  p.offline(false);
  await env.clock.advance(10000);
  await settle(env, m, p);
  check([m, p].every((d) => d.S.data.settings.goals.dip === 9 && dows(d) === '0123456'), 'a device that updates with unsent changes does not undo what the other device sent meanwhile', [m.S.data.settings.goals, dows(m), dows(p)]);
  check([m, p].every((d) => d.S.data.settings.restSound === false && exIn(d, 'home-wed-3') === 'chin-up'), 'and its unsent changes arrive', [m.S.data.settings.restSound, exIn(m, 'home-wed-3')]);
  // f. the same, but the other device is still on the old version and had sent a change: what reached GitHub is kept
  env = world();
  let q = await bootApp(env, 'Q', null, { old: true });
  o = await bootApp(env, 'O', null, { old: true });
  await converge(env, [q, o]);
  q.offline(true);
  await env.clock.advance(60000);
  o.S.data.settings.goals.dip = 7;                  // sent at once
  o.S.save('settings');
  await env.clock.drive(o.S.flush());
  await env.clock.advance(60000);
  q.S.data.settings.restSound = false;              // unsent, on the old version
  q.S.save('settings');
  q.close();
  q = await reload(env, q, false, { old: false });
  seedPlans(q);
  q.offline(false);
  await env.clock.advance(10000);
  await settle(env, q, o);
  check([q, o].every((d) => d.S.data.settings.goals.dip === 7), 'next to an old device too: the goal that had reached GitHub is kept', [q.S.data.settings, plain(o.S.data.settings)]);
  // g. an unsent change that is OLDER than the device's last look at GitHub keeps its own time at the update: what the
  //    other device changed after it (and sends later) still arrives
  env = world();
  let u = await bootApp(env, 'U', null, { old: true }), v = await bootApp(env, 'V', null, { old: true });
  await converge(env, [u, v]);
  await env.clock.advance(3600000);
  v = await reopen(env, v, { old: false });         // V has the new version
  v.offline(true);
  await env.clock.advance(60000);
  for (let i = 0; i < 12; i++) env.server.forcePut.push(500);     // GitHub refuses writes for a while
  u.S.data.settings.restSound = false;              // U, on the old version: saved, but it cannot be sent
  u.S.save('settings');
  await env.clock.drive(u.S.flush());
  await env.clock.advance(30000);
  v.S.data.settings.goals.dip = 9;                  // V, offline, changes something else half a minute later
  v.S.save('settings');
  await wake(env, u);                               // U looks at GitHub once more (reading works), and still cannot write
  check(u.S.status().pending > 0 && u.S.status().lastSyncAt > 0, 'the old device has looked at GitHub after its change, which is still unsent', u.S.status());
  u.close();
  env.server.forcePut.length = 0;
  u = await reload(env, u, false, { old: false });  // U takes the update
  seedPlans(u);
  v.offline(false);
  await env.clock.advance(10000);
  u.offline(false);
  await env.clock.advance(10000);
  await settle(env, u, v);
  check([u, v].every((d) => d.S.data.settings.goals.dip === 9 && d.S.data.settings.restSound === false), 'the goal the other device set after that change arrives, and the unsent change too', [u.S.data.settings, v.S.data.settings]);
});

test('40 a new or wiped device never brings library defaults into a plan that is already synced', async () => {
  // a. devices that have only ever run this version; an exercise removed more than 180 days ago; then a new device
  let env = world();
  const a = await bootApp(env, 'A');
  await env.clock.advance(5000);
  a.L.removeItem(a.S.data.plans, 'home-mon-5');
  a.S.save('plans');
  await env.clock.drive(a.S.flush());
  await env.clock.advance(181 * DAY);
  a.S.data.plans.active = 'gym';                    // any later change: the file no longer lists the removal
  a.S.save('plans');
  await env.clock.drive(a.S.flush());
  check(env.server.text(DIR + 'plans.json').indexOf('home-mon-5') < 0, 'half a year later the file on GitHub no longer mentions the removed exercise');
  env.server.reset();
  const b = await bootApp(env, 'B');                // a new phone, or a browser that cleared the site's storage
  await converge(env, [a, b]);
  check(!item(a, 'home-mon-5') && !item(b, 'home-mon-5') && alike(content(a.S.data.plans), content(b.S.data.plans)), 'a new device does not bring back an exercise that was removed more than 180 days ago', [daySlots(a, 'home-mon'), daySlots(b, 'home-mon')]);
  check(env.server.count('PUT') === 0, 'and writes nothing', env.server.trace('B'));
  // the same for a new device whose plan was edited before it connected: its edit arrives, its defaults do not
  const c = await bootApp(env, 'C', null, { connect: false });
  await env.clock.advance(1000);
  c.L.updateItem(c.S.data.plans, 'home-sat-3', { sets: [6, 6] });
  c.S.save('plans');
  await env.clock.drive(c.S.configure(CFG));
  await converge(env, [c, a, b]);
  check([a, b, c].every((d) => !item(d, 'home-mon-5') && item(d, 'home-sat-3').sets.join() === '6,6' && d.S.data.plans.active === 'gym'), 'a new device edited before its first connection adds its edit and nothing else', [a, b, c].map((d) => [daySlots(d, 'home-mon'), item(d, 'home-sat-3').sets, d.S.data.plans.active]));
  // b. a new device whose app has other defaults (a newer library): they stay out of the plan the owner has
  env = world();
  const first = await bootApp(env, 'A');
  await env.clock.advance(5000);
  first.L.updateItem(first.S.data.plans, 'home-tue-2', { sets: [5, 5] });      // the owner has worked on the plan
  first.S.save('plans');
  await env.clock.drive(first.S.flush());
  const had = copy(content(first.S.data.plans));
  const other = makeDevice('B', env, null);
  const day0 = other.Lib.PROGRAMMES.find((x) => x.id === 'home').days[0];
  day0.items.forEach((it, i) => { if (i > 0 && i < 6) it.note = 'other wording ' + i; });
  day0.items.splice(3, 0, Object.assign({}, day0.items[2], { slot: 'home-mon-9', exerciseId: 'dip', note: 'only in the other library' }));
  await env.clock.drive(other.S.init());
  seedPlans(other);
  await env.clock.drive(other.S.configure(CFG));
  await converge(env, [first, other]);
  check(alike(content(first.S.data.plans), had) && alike(content(other.S.data.plans), had) && !item(other, 'home-mon-9'), 'a new device with other library defaults takes the synced plan as it is; none of its defaults get into it', [daySlots(first, 'home-mon'), daySlots(other, 'home-mon'), item(first, 'home-mon-2').note]);
  // c. two devices that have only their defaults, and different ones: each keeps its own and neither keeps writing;
  //    the first real change then decides for both
  env = world();
  const x = await bootApp(env, 'X');
  const y = makeDevice('Y', env, null);
  y.Lib.PROGRAMMES.find((v) => v.id === 'home').days[0].items[1].note = 'other wording';
  await env.clock.drive(y.S.init());
  seedPlans(y);
  await env.clock.drive(y.S.configure(CFG));
  env.server.reset();
  for (let i = 0; i < 4; i++) { await wake(env, x); await wake(env, y); }
  check(env.server.count('PUT') === 0 && item(y, 'home-mon-2').note === 'other wording' && item(x, 'home-mon-2').note !== 'other wording', 'two devices with different defaults and no change yet: neither overwrites the other, and nothing is written', env.server.trace('X').concat(env.server.trace('Y')));
  await env.clock.advance(60000);
  x.L.updateItem(x.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  x.S.save('plans');
  await env.clock.drive(x.S.flush());
  await converge(env, [x, y]);
  check(alike(content(x.S.data.plans), content(y.S.data.plans)) && item(y, 'home-mon-2').note !== 'other wording' && item(y, 'home-tue-2').sets.join() === '5,5', 'after the first real change on one of them the other takes that plan as a whole', [item(y, 'home-mon-2').note, item(y, 'home-tue-2').sets]);
  // d. what the app adds by itself to a plan somebody has worked with (a programme a newer library brings, saved with
  //    { stamp: false }) is not a default any more: it reaches the other device and stays
  await env.clock.advance(60000);
  x.S.data.plans.programmes.park = { id: 'park', name: 'Park week', schedule: 'flex', days: [{ id: 'park-session', dow: null, title: 'Park', items: [{ slot: 'park-1', exerciseId: 'dip' }] }] };
  x.S.save('plans', { stamp: false });
  await env.clock.drive(x.S.flush());
  for (let i = 0; i < 2; i++) { await wake(env, y); await wake(env, x); }
  check([x, y].every((d) => !!d.S.data.plans.programmes.park && exIn(d, 'park-1') === 'dip'), 'a programme the app adds by itself to a plan that is in use reaches the other device and stays on both', [Object.keys(x.S.data.plans.programmes), Object.keys(y.S.data.plans.programmes)]);
  // e. a default exercise removed long ago (the note of its removal has aged out) does not come back with an old backup
  env = world();
  let k = await bootApp(env, 'K');
  await env.clock.advance(5000);
  k.L.updateItem(k.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  k.S.save('plans');
  await env.clock.drive(k.S.flush());
  const early = JSON.stringify(k.S.exportAll());    // a backup from the first week
  await env.clock.advance(60000);
  k.L.removeItem(k.S.data.plans, 'home-mon-5');
  k.S.save('plans');
  await env.clock.drive(k.S.flush());
  await env.clock.advance(181 * DAY);
  k.L.updateItem(k.S.data.plans, 'home-tue-2', { sets: [6, 6] });
  k.S.save('plans');
  await env.clock.drive(k.S.flush());
  k = await reopen(env, k);
  check(k.storage.map.get('calilog_data_plans').indexOf('home-mon-5') < 0, 'half a year later the device no longer has any note of the removed exercise');
  const merged = k.S.importAll(early, { mode: 'merge' });
  await env.clock.advance(10000);
  check(merged.ok && !item(k, 'home-mon-5') && daySlots(k, 'home-mon').indexOf('home-mon-5') < 0 && item(k, 'home-tue-2').sets.join() === '6,6', 'merging the early backup does not bring the removed default exercise back, nor the older target', [merged, daySlots(k, 'home-mon'), item(k, 'home-tue-2').sets]);
  check(onGitHub(env, 'plans').programmes.home.days[0].items.every((it) => it.slot !== 'home-mon-5'), 'and GitHub\'s copy stays without it');
  // f. a new device has nothing of its own: when it merges a backup of the owner's plan it ends with that plan as a
  //    whole (an exercise the owner removed long ago is not left over from the new device's defaults)
  const freshWith = async (sub, file, name) => {
    const fresh = await bootApp(sub, name, null, { connect: false });
    const res = fresh.S.importAll(file, { mode: 'merge' });
    return { fresh, res };
  };
  env = world();
  let own = await bootApp(env, 'A', null, { connect: false });       // 1. a device that has only ever run this version
  await env.clock.advance(5000);
  own.L.removeItem(own.S.data.plans, 'home-mon-5');
  own.S.save('plans');
  own.S.data.settings.goals.dip = 10;
  own.S.save('settings');
  await env.clock.advance(181 * DAY);
  own.L.updateItem(own.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  own.S.save('plans');
  let backup = JSON.stringify(own.S.exportAll());
  let got = await freshWith(env, backup, 'F1');
  check(got.res.ok && alike(content(got.fresh.S.data.plans), content(own.S.data.plans)) && !item(got.fresh, 'home-mon-5') && got.fresh.S.data.settings.goals.dip === 10,
    'a new device that merges the owner\'s backup ends with exactly the owner\'s plan', [got.res, daySlots(got.fresh, 'home-mon'), daySlots(own, 'home-mon')]);
  env = world();
  own = await bootApp(env, 'B', null, { old: true, connect: false });   // 2. the owner's data comes from the version before
  await env.clock.advance(5000);
  own.L.removeItem(own.S.data.plans, 'home-mon-5');
  own.S.save('plans');
  const oldStyle = JSON.stringify(own.S.exportAll());                 // (a backup made by that version)
  await env.clock.advance(3600000);
  own = await reopen(env, own, { old: false });
  await env.clock.advance(60000);
  own.L.updateItem(own.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  own.S.save('plans');
  backup = JSON.stringify(own.S.exportAll());
  got = await freshWith(env, backup, 'F2');
  check(got.res.ok && alike(content(got.fresh.S.data.plans), content(own.S.data.plans)) && !item(got.fresh, 'home-mon-5'), 'the same when the owner\'s plan was taken over from the version before', [got.res, daySlots(got.fresh, 'home-mon')]);
  got = await freshWith(env, oldStyle, 'F3');
  check(got.res.ok && !item(got.fresh, 'home-mon-5') && daySlots(got.fresh, 'home-mon') === 'home-mon-1 home-mon-2 home-mon-3 home-mon-4 home-mon-6 home-mon-7', 'and with a backup that the version before made', [got.res, daySlots(got.fresh, 'home-mon')]);
  // ...the new device then connects to an empty repository: what it sends is the owner's plan
  const sent = await env.clock.drive(got.fresh.S.configure(CFG));
  await env.clock.advance(10000);
  check(sent.ok && onGitHub(env, 'plans').programmes.home.days[0].items.every((it) => it.slot !== 'home-mon-5'), 'and what it then writes to GitHub is that plan, without the removed exercise', sent);
  // ...while a device that has a plan of its own keeps what the backup lacks (merge never takes away)
  const mine = await bootApp(env, 'G', null, { connect: false });
  await env.clock.advance(5000);
  mine.L.addItem(mine.S.data.plans, 'home', 'home-sat', 'dip');
  mine.S.save('plans');
  const kept = mine.S.importAll(backup, { mode: 'merge' });
  check(kept.ok && exIn(mine, 'home-sat-x1') === 'dip' && !!item(mine, 'home-mon-5') && item(mine, 'home-tue-2').sets.join() === '5,5', 'a device with a plan of its own keeps what the backup lacks and takes what the backup changed',
    [kept, daySlots(mine, 'home-sat'), daySlots(mine, 'home-mon')]);
  // g. a plan that was changed under the version before and then taken over: a new device with ANOTHER library, whose
  //    plan was edited before its first sync, adds that one edit and changes nothing else in it
  env = world();
  let owner = await bootApp(env, 'P', null, { old: true });
  await env.clock.advance(5000);
  owner.L.setFirstDay(owner.S.data.plans, 'home', 0);
  owner.S.save('plans');
  await env.clock.drive(owner.S.flush());
  await env.clock.advance(3600000);
  owner = await reopen(env, owner, { old: false });
  const ownersMonday = copy(home(owner).days[0]);
  const newcomer = makeDevice('N', env, null);
  const libDay = newcomer.Lib.PROGRAMMES.find((v) => v.id === 'home').days[0];
  libDay.items.forEach((it, i) => { if (i > 0 && i < 6) it.note = 'other wording ' + i; });
  const dropped = libDay.items.splice(3, 1)[0].slot;                  // the other library lacks one default exercise...
  libDay.items.splice(3, 0, Object.assign({}, libDay.items[2], { slot: 'home-mon-9', exerciseId: 'dip', note: 'only in the other library' }));   // ...and has another
  await env.clock.drive(newcomer.S.init());
  seedPlans(newcomer);
  await env.clock.advance(1000);
  newcomer.L.updateItem(newcomer.S.data.plans, 'home-sat-3', { sets: [6, 6] });
  newcomer.S.save('plans');
  await env.clock.drive(newcomer.S.configure(CFG));
  await converge(env, [newcomer, owner]);
  check(dropped === 'home-mon-4' && [owner, newcomer].every((d) => alike(home(d).days[0], ownersMonday) && !!item(d, 'home-mon-4') && !item(d, 'home-mon-9')), 'the owner\'s day keeps its exercises and its wording on both devices',
    [dropped, daySlots(owner, 'home-mon'), daySlots(newcomer, 'home-mon'), item(newcomer, 'home-mon-2').note]);
  check([owner, newcomer].every((d) => item(d, 'home-sat-3').sets.join() === '6,6' && dows(d) === '0123456') && alike(content(owner.S.data.plans), content(newcomer.S.data.plans)), 'and the new device\'s one edit is on both',
    [item(owner, 'home-sat-3').sets, dows(newcomer)]);
});

test('41 two devices that take the update with different stored copies: what the newer copy had removed stays removed', async (env) => {
  let p = await bootApp(env, 'P', null, { old: true }), c = await bootApp(env, 'C', null, { old: true });
  p.S.data.settings.goals.dip = 5;
  p.S.save('settings');
  p.L.updateItem(p.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  p.S.save('plans');
  await converge(env, [p, c]);
  check(c.S.data.settings.goals.dip === 5 && !!item(c, 'home-mon-5'), 'two devices on the version before, in step: a goal, and the plan with all its exercises');
  const early = JSON.stringify(p.S.exportAll());    // a backup made then, by the version before
  c.offline(true);                                  // the computer is not used for a while
  await env.clock.advance(3600000);
  delete p.S.data.settings.goals.dip;               // meanwhile the phone, still on the version before, removes the goal and an exercise
  p.S.save('settings');
  p.L.removeItem(p.S.data.plans, 'home-mon-5');
  p.S.save('plans');
  await env.clock.drive(p.S.flush());
  await env.clock.advance(3600000);
  p = await reopen(env, p, { old: false });         // the phone gets the new version and changes two other things
  await env.clock.advance(60000);
  p.S.data.settings.restSound = false;
  p.S.save('settings');
  p.L.swapExercise(p.S.data.plans, 'home-wed-3', 'chin-up');
  p.S.save('plans');
  await env.clock.drive(p.S.flush());
  await env.clock.advance(3600000);
  c.close();
  c = await reload(env, c, false, { old: false });  // the computer gets the new version too, with the older copies it still holds
  seedPlans(c);
  check(c.S.data.settings.goals.dip === 5 && !!item(c, 'home-mon-5'), 'the computer starts the new version with the goal and the exercise that were removed on the phone');
  c.offline(false);
  await env.clock.advance(10000);
  for (let i = 0; i < 3; i++) { await wake(env, c); await wake(env, p); }
  check([p, c].every((d) => !('dip' in d.S.data.settings.goals) && !item(d, 'home-mon-5') && daySlots(d, 'home-mon').indexOf('home-mon-5') < 0), 'the goal and the exercise removed before the update stay removed on both devices',
    [p.S.data.settings.goals, c.S.data.settings.goals, daySlots(p, 'home-mon'), daySlots(c, 'home-mon')]);
  check([p, c].every((d) => d.S.data.settings.restSound === false && exIn(d, 'home-wed-3') === 'chin-up' && item(d, 'home-tue-2').sets.join() === '5,5'), 'and what the phone changed after its update is on both, next to what was there before',
    [p.S.data.settings.restSound, c.S.data.settings.restSound, exIn(p, 'home-wed-3'), exIn(c, 'home-wed-3')]);
  check(!('dip' in onGitHub(env, 'settings').goals) && alike(content(p.S.data.plans), content(c.S.data.plans)) && quiet([p, c]), 'GitHub agrees, both hold the same plan, and nothing is left to send', onGitHub(env, 'settings').goals);
  // a device that never had the removed goal and exercise (a new one) merges the early backup: they do not come back
  const n = await bootApp(env, 'N');
  check(!('dip' in n.S.data.settings.goals) && !item(n, 'home-mon-5') && exIn(n, 'home-wed-3') === 'chin-up', 'a new device takes the plan and the settings as they are now', [n.S.data.settings.goals, daySlots(n, 'home-mon')]);
  await env.clock.advance(60000);
  const merged = n.S.importAll(early, { mode: 'merge' });
  check(merged.ok && !('dip' in n.S.data.settings.goals) && !item(n, 'home-mon-5') && n.S.data.settings.restSound === false && exIn(n, 'home-wed-3') === 'chin-up', 'merging the early backup there brings back neither what was removed nor the older values',
    [merged, n.S.data.settings, daySlots(n, 'home-mon'), exIn(n, 'home-wed-3')]);
});

test('42 an exercise added to the same day on two devices before they sync: both stay, on both', async (env) => {
  const a = await bootApp(env, 'A'), b = await bootApp(env, 'B');
  await env.clock.advance(5000);
  a.L.updateItem(a.S.data.plans, 'home-tue-2', { sets: [5, 5] });     // the plan is in use
  a.S.save('plans');
  await converge(env, [a, b]);
  // as the app adds an exercise: with the exercise's tag in the slot name (CaliLogic.slotTag)
  const add = (d, dayId, exerciseId) => { const it = d.L.addItem(d.S.data.plans, 'home', dayId, exerciseId, { tag: d.L.slotTag(exerciseId) }); d.S.save('plans'); return it.slot; };
  const friday = (plans) => plans.programmes.home.days.find((x) => x.id === 'home-fri').items;
  a.offline(true);
  b.offline(true);
  await env.clock.advance(60000);
  const sa = add(a, 'home-fri', 'dip');
  await env.clock.advance(60000);
  const sb = add(b, 'home-fri', 'chin-up');
  check(sa !== sb && /^home-fri-x1-[a-z0-9]{6}$/.test(sa) && /^home-fri-x1-[a-z0-9]{6}$/.test(sb), 'each device gives the exercise it adds a name of its own', [sa, sb]);
  a.offline(false);
  b.offline(false);
  await env.clock.advance(10000);
  await converge(env, [a, b]);
  check([a, b].every((d) => exIn(d, sa) === 'dip' && exIn(d, sb) === 'chin-up' && friday(d.S.data.plans).length === 9), 'after the sync both added exercises are in the day, on both devices', [daySlots(a, 'home-fri'), daySlots(b, 'home-fri')]);
  check(daySlots(a, 'home-fri') === daySlots(b, 'home-fri') && friday(a.S.data.plans)[8].slot === 'home-fri-7' && daySlots(a, 'home-fri').indexOf('home-fri-1 home-fri-2 home-fri-3 home-fri-4 home-fri-5 home-fri-6 ') === 0,
    'in the same order on both: after the exercises that were there, in front of the cool-down', [daySlots(a, 'home-fri'), daySlots(b, 'home-fri')]);
  check(friday(onGitHub(env, 'plans')).length === 9 && friday(onGitHub(env, 'plans')).some((it) => it.slot === sa) && friday(onGitHub(env, 'plans')).some((it) => it.slot === sb), 'and both are on GitHub');
  env.server.reset();
  for (let i = 0; i < 3; i++) { await wake(env, a); await wake(env, b); }
  check(env.server.count('PUT') === 0 && quiet([a, b]), 'nothing more is written afterwards', env.server.trace('A').concat(env.server.trace('B')));
  // one of the two apps is older and adds without a tag: its name is different too
  a.offline(true);
  b.offline(true);
  await env.clock.advance(60000);
  const sc = add(a, 'home-sat', 'dip');
  const plainItem = b.L.addItem(b.S.data.plans, 'home', 'home-sat', 'chin-up');
  b.S.save('plans');
  a.offline(false);
  b.offline(false);
  await env.clock.advance(10000);
  await converge(env, [a, b]);
  check(plainItem.slot === 'home-sat-x1' && [a, b].every((d) => exIn(d, sc) === 'dip' && exIn(d, 'home-sat-x1') === 'chin-up'), 'an exercise added with a tag and one added without both stay as well', [daySlots(a, 'home-sat'), daySlots(b, 'home-sat')]);
  // the SAME exercise added to one day on both devices is one exercise afterwards, not two
  a.offline(true);
  b.offline(true);
  await env.clock.advance(60000);
  const d1 = add(a, 'home-tue', 'dip');
  await env.clock.advance(60000);
  const d2 = add(b, 'home-tue', 'dip');
  b.L.updateItem(b.S.data.plans, d2, { sets: [4, 4] });
  b.S.save('plans');
  a.offline(false);
  b.offline(false);
  await env.clock.advance(10000);
  await converge(env, [a, b]);
  const dips = (d) => home(d).days.find((x) => x.id === 'home-tue').items.filter((it) => it.exerciseId === 'dip');
  check(d1 === d2 && [a, b].every((d) => dips(d).length === 1 && dips(d)[0].sets.join() === '4,4'), 'the same exercise added to one day on both devices is there once, as the device that added it last has it', [d1, d2, daySlots(a, 'home-tue'), daySlots(b, 'home-tue')]);
});

test('43 Undo of a swap and of a removal puts back only its own change: what the other device changed meanwhile stays', async (env) => {
  const a = await bootApp(env, 'A'), b = await bootApp(env, 'B');
  await env.clock.advance(5000);
  a.L.updateItem(a.S.data.plans, 'home-tue-2', { sets: [5, 5] });
  a.S.save('plans');
  await converge(env, [a, b]);
  // A swaps an exercise that is in three days, then removes another one; each time with a copy taken before, as the screen does
  await env.clock.advance(60000);
  const beforeSwap = copy(a.S.data.plans);
  const swapped = a.L.swapExercise(a.S.data.plans, 'home-mon-3', 'dip', { allMatching: true });
  a.S.save('plans');
  const beforeRemove = copy(a.S.data.plans);
  a.L.removeItem(a.S.data.plans, 'home-sat-4');
  a.S.save('plans');
  await env.clock.drive(a.S.flush());
  check(swapped.length === 3 && exIn(a, 'home-fri-2') === 'dip' && !item(a, 'home-sat-4'), 'one device swaps an exercise in three days and removes another');
  // in the seconds after, B (which has not fetched) moves the week and changes two targets; that arrives on A
  await env.clock.advance(1000);
  b.L.setFirstDay(b.S.data.plans, 'home', 0);
  b.S.save('plans');
  b.L.updateItem(b.S.data.plans, 'home-mon-4', { sets: [4, 4] });
  b.L.updateItem(b.S.data.plans, 'home-sat-2', { sets: [6, 6] });
  b.S.save('plans');
  await env.clock.drive(b.S.flush());
  await env.clock.drive(a.S.pull());
  check(dows(a) === '0123456' && item(a, 'home-mon-4').sets.join() === '4,4' && item(a, 'home-sat-2').sets.join() === '6,6' && exIn(a, 'home-fri-2') === 'dip', 'the other device\'s changes arrive while Undo is still on offer');
  // A presses Undo for both
  await env.clock.advance(1000);
  const back = a.L.restoreSwap(a.S.data.plans, beforeSwap, swapped, 'dip');
  a.S.save('plans');
  const put = a.L.restoreItem(a.S.data.plans, beforeRemove, 'home-sat-4');
  a.S.save('plans');
  await converge(env, [a, b]);
  check(back.length === 3 && [a, b].every((d) => exIn(d, 'home-mon-3') === 'tuck-l-sit' && exIn(d, 'home-wed-7') === 'tuck-l-sit' && exIn(d, 'home-fri-2') === 'tuck-l-sit'), 'Undo puts the earlier exercise back in all three days, on both devices', [back, exIn(a, 'home-mon-3'), exIn(b, 'home-wed-7')]);
  check(put === true && [a, b].every((d) => daySlots(d, 'home-sat') === 'home-sat-1 home-sat-2 home-sat-3 home-sat-4 home-sat-5 home-sat-6' && exIn(d, 'home-sat-4') === 'pike-push-up'), 'and the removed exercise back in its place', [daySlots(a, 'home-sat'), daySlots(b, 'home-sat')]);
  check([a, b].every((d) => dows(d) === '0123456' && item(d, 'home-mon-4').sets.join() === '4,4' && item(d, 'home-sat-2').sets.join() === '6,6' && item(d, 'home-tue-2').sets.join() === '5,5'),
    'what the other device changed in those seconds is still there on both: the moved week and the two targets', [dows(a), dows(b), item(a, 'home-mon-4').sets, item(b, 'home-sat-2').sets]);
  check(alike(content(a.S.data.plans), content(b.S.data.plans)) && alike(content(a.S.data.plans), content(onGitHub(env, 'plans'))) && quiet([a, b]), 'both devices and GitHub hold the same plan, and nothing is left to send');
  // an Undo with nothing to put back changes nothing and sends nothing
  env.server.reset();
  const again = a.L.restoreItem(a.S.data.plans, beforeRemove, 'home-sat-4');
  a.S.save('plans');
  await env.clock.advance(10000);
  check(again === false && env.server.count('PUT') === 0, 'pressing Undo when the exercise is already back changes nothing and sends nothing', env.server.trace('A'));
  // a swap that the other device has swapped again in the meantime is not this device's to undo
  await env.clock.advance(60000);
  const beforeSecond = copy(a.S.data.plans);
  const second = a.L.swapExercise(a.S.data.plans, 'home-wed-3', 'feet-elevated-push-up');
  a.S.save('plans');
  await env.clock.drive(a.S.flush());
  await env.clock.advance(1000);
  await env.clock.drive(b.S.pull());
  b.L.swapExercise(b.S.data.plans, 'home-wed-3', 'pike-push-up');
  b.S.save('plans');
  await env.clock.drive(b.S.flush());
  await env.clock.drive(a.S.pull());
  await env.clock.advance(1000);
  const undone = a.L.restoreSwap(a.S.data.plans, beforeSecond, second, 'feet-elevated-push-up');
  a.S.save('plans');
  await converge(env, [a, b]);
  check(second.length === 1 && undone.length === 0 && [a, b].every((d) => exIn(d, 'home-wed-3') === 'pike-push-up'), 'Undo leaves a slot alone that the other device has swapped again since', [undone, exIn(a, 'home-wed-3'), exIn(b, 'home-wed-3')]);
});

let watchdog = null;
(async () => {
  const only = process.argv.slice(2).filter((a) => a.indexOf('--') !== 0)[0];
  watchdog = setTimeout(() => { console.log('FAIL the test run hung (120 s)'); process.exit(1); }, 120000);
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
