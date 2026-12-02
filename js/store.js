/*
 * js/store.js  ->  window.CaliStore      Persistence and GitHub sync for CaliLog. It renders nothing.
 * Classic script (no modules). Loads in Node through vm with a stubbed window (see tools/test-store.js).
 * Tests:  node tools/test-store.js   (optional argument: part of a test name, e.g. "09")
 *
 * ---------------------------------------------------------------------------------------------------------
 * DATA (CaliStore.data, four keys; LIVE objects that callers mutate and then save(key))
 *   sessions : Session[]          custom : CustomExercise[]        (arrays; may hold tombstones, see below)
 *   plans    : { updatedAt, libVersion, active, programmes }       settings : { updatedAt, startedOn, goals,
 *                                                                    pathLevels, restSound, dismissed }
 *   Defaults: plans { updatedAt:0, libVersion:0, active:'home', programmes:{} };
 *             settings { updatedAt:0, startedOn:null, goals:{}, pathLevels:{}, restSound:true, dismissed:{} }.
 *   init() merges these defaults into what was stored, so a field added later appears with its default.
 *   Records are stored as given: fields the store does not know about are kept and synced untouched.
 *   Tombstone: { id, deleted:true, updatedAt } (sessions also keep "date"). Never read data.sessions or
 *   data.custom directly for display: use sessions() / custom() / get(), which skip tombstones.
 *
 * IDENTITY (what stays the same object)
 *   CaliStore.data, data.sessions, data.custom, data.plans and data.settings are never replaced, not by init()
 *   (again), not by a merge and not by an import: their contents are changed in place.
 *   A merge keeps the object identity of a record that was live and stays live (its fields are overwritten in
 *   place). A record that becomes a tombstone, or arrives new, is a different object, and sessions() / custom()
 *   return new arrays each call.
 *   WHAT CALLERS MUST DO AFTER a 'change' EVENT: re-read through sessions() / custom() / get(key, id) /
 *   data.plans / data.settings, re-render, and do not trust a record object held from before (it may now be a
 *   tombstone or have new field values). 'change' is only emitted for changes that did NOT come from the caller's
 *   own save(): { keys:[...], source:'remote' } (a pull, or another browser tab of the app saving) or
 *   { keys:[...], source:'import' }.
 *
 * LOCAL STORAGE (prefix calilog_ only; keys of other apps on the same origin are never read or written, and the
 * store never enumerates or clears storage)
 *   calilog_data_<key>   the key's committed JSON         calilog_pending   JSON list of unsynced file names
 *   calilog_gh           { token, owner, repo, branch }    calilog_meta      { lastSyncAt, authExpired }
 *   calilog_corrupt_<key> unreadable text found under calilog_data_<key> at start, kept so it is not lost
 *   If storage is missing or throws (private mode, quota) the store carries on in memory and status().lastError
 *   says so; it retries the failed writes on the next save and clears the message when they succeed.
 *
 * API  (everything below is on window.CaliStore; nothing throws unless stated)
 *   init() -> Promise<void>   Loads local data (resolves as soon as it is ready; a corrupt key falls back to its
 *       default, is reported in status().lastError and is kept in calilog_corrupt_<key>; tombstones older than
 *       180 days are not loaded). If GitHub is configured and the browser is online it starts pull() in the
 *       background and does NOT wait for it. It also attaches the browser listeners (online, offline, focus,
 *       pagehide, visibilitychange, storage) once. Calling it AGAIN does not reload memory from storage (records
 *       that could not be written to storage would be lost): it folds in whatever another tab stored (emitting 'change' with
 *       source 'remote' if memory changed), retries failed storage writes and starts a pull if sync is possible.
 *   save(key, opts?)   key: 'sessions' | 'custom' | 'plans' | 'settings'. Call it after mutating data[key].
 *       It compares with the last committed state, so only what really changed is stamped and synced:
 *         arrays   a record whose content changed (and whose updatedAt you did not raise yourself) gets
 *                  updatedAt = now; unchanged records are left alone; a record you spliced out by hand is put
 *                  back (use remove()); entries without an id and repeated ids are dropped.
 *         objects  data[key].updatedAt = now, only when the content changed (a no-op save sends nothing).
 *       It writes localStorage at once, marks the affected files pending and schedules a push after a quiet
 *       period (hooks.debounceMs, 4000 ms; saves that never pause are still pushed every hooks.maxWaitMs, 30 s).
 *       opts.now === true pushes immediately instead of waiting. Time is always read from hooks.now, and an
 *       updatedAt is always larger than the record's previous one, so edits made within one millisecond still order.
 *       opts.stamp === false (plans / settings only) saves the changed content WITHOUT raising updatedAt, i.e.
 *       without claiming to be newer. USE IT FOR SEEDING DEFAULTS OR LIBRARY UPGRADES (for example filling plans from
 *       CaliLib.PROGRAMMES on first run): any remote copy with a real updatedAt then wins over it. A normal
 *       save('plans') / save('settings') on a device that has not pulled yet claims "newest" and replaces the whole
 *       object on every other device. Limits of stamp:false: if GitHub already has the file, a changed object whose
 *       updatedAt did not rise is not pushed (it only syncs once updatedAt rises); if GitHub lacks the file it is written.
 *       Every save also reads what another browser tab stored under the same key and merges it first (read-merge-write),
 *       so two open tabs never overwrite each other's records in localStorage; if that brought in anything new a
 *       'change' { source:'remote' } is emitted.
 *   upsert(key, record) -> record   Arrays only. Stamps record.updatedAt, replaces the record with the same id or
 *       appends it, then save(key). Returns the same object.
 *   remove(key, id)   Arrays only. Replaces the live record with a tombstone { id, deleted:true, updatedAt,
 *       date? } (date kept for sessions so the tombstone stays in the right year file), then save(key).
 *   sessions() -> Session[]   Live sessions sorted by date, then startedAt, then id; a new array each call.
 *   custom() -> CustomExercise[]   Live custom exercises (a new array each call).
 *   get(key, id) -> record | undefined   Live record of 'sessions' or 'custom' by id.
 *   flush() -> Promise<void>   Pushes everything pending now (also what the debounce timer, the pagehide and
 *       visibilitychange-to-hidden events and the 'online' event call). Resolves when the round has settled,
 *       whether it succeeded or failed. Resolves at once when nothing is pending, GitHub is not configured, the
 *       browser is offline or authExpired is set.
 *   pull() -> Promise<boolean>   Reads every data/cali file that changed, merges into memory and localStorage,
 *       emits 'change' (source 'remote') if anything changed and resolves true; then pushes whatever the merge
 *       left newer locally than on GitHub. Resolves false when nothing changed or sync is not possible.
 *   on(event, fn) / off(event, fn)   'change' -> fn({ keys, source })   'sync' -> fn(status()), emitted whenever
 *       status() would return something different. A listener that throws is logged and ignored.
 *   status() -> { configured, online, pending (number of unsynced files), syncing, authExpired,
 *       lastSyncAt (ms | null), lastError (string | null) }   lastError is plain-language text meant to be shown:
 *       storage problem first, then unreadable local data, then the last sync problem.
 *   config() -> { owner, repo, branch, hasToken }   the token itself is never returned (by anything).
 *   configure({ token, owner, repo, branch }) -> Promise<{ ok, message }>   Validates against the GitHub API
 *       (repository exists and is not public, token can reach it and write to it, branch exists); on success stores
 *       the config, clears authExpired, pulls, merges and pushes. A blank token keeps the stored token. repo may be
 *       "owner/repo" or the repository's web address; a blank branch means the repository's default branch.
 *       On failure nothing is stored and message says what to fix, with one exception: if GitHub accepts reading but
 *       then refuses the first write (token without write access), the details ARE stored, authExpired is set and
 *       { ok:false } is returned; connect again with a better token. message is always safe to show.
 *   disconnect()   Forgets the GitHub config (local data untouched, pending list kept for a later connection).
 *   exportAll() -> { app:'CaliLog', version:1, exportedAt: ISO string, data:{ sessions, custom, plans, settings } }
 *       Live records only, deep copies, no token.
 *   importAll(objOrJsonText, { mode:'merge'|'replace' }) -> { ok, message }   Validates the whole file first
 *       (app 'CaliLog', version 1, lists of records with ids and a sane updatedAt, sessions with a valid date, a text
 *       note and items that each have an exerciseId and a sets list, custom with a name, plans with a programmes
 *       object and an active of home or gym, settings an object); anything wrong returns { ok:false, message } and changes nothing. 'merge' (the default) follows
 *       the sync rules below. 'replace' makes the file the truth: file records win and are re-stamped if needed
 *       so the replacement also wins on the user's other devices, live records not in the file become tombstones,
 *       plans / settings in the file replace the local ones. Emits one 'change' { keys, source:'import' } with
 *       the keys that changed (none if nothing changed), then syncs in the background.
 *   uid(prefix) -> string   prefix + base-36 time + counter + random (collision safe across devices and reloads).
 *   today() -> 'YYYY-MM-DD' (local time, computed on every call)   dateStr(Date) -> 'YYYY-MM-DD'
 *   parseDate(str) -> Date at local midnight   addDays(str, n) -> str   weekStart(str) -> the Monday of that
 *   week   dow(str) -> 0..6 (0 = Sunday)
 *
 * GITHUB LAYOUT (Contents API, in its own folder so that other apps can share the repository)
 *   data/cali/sessions-<YYYY>.json  one file per calendar year of session.date (a session with no valid date
 *                                   goes to sessions-0000.json), data/cali/custom.json, plans.json, settings.json
 *   Arrays: "[", one JSON record per line separated by ",", "]" (small diffs). Objects: JSON.stringify(obj, null, 1).
 *   UTF-8 <-> base64 is done by hand on top of TextEncoder / TextDecoder (no escape / unescape / btoa).
 *   Reads: GET .../contents/<path>?ref=<branch>, headers Authorization Bearer, Accept
 *   application/vnd.github+json, X-GitHub-Api-Version 2022-11-28, cache 'no-store'. 404 = no such file yet. An empty
 *   "content" with size > 0 (file over 1 MB) is fetched again with Accept application/vnd.github.raw+json.
 *   Writes: PUT { message:'CaliLog: update <file>', content, branch, sha? }.
 *
 * SYNC RULES
 *   Arrays merge by id: the larger updatedAt wins, a tie goes to the local copy. Tombstones are ordinary records,
 *   so a delete beats an older edit and a stale copy can never bring a record back; an edit newer than the delete
 *   wins. Tombstones older than 180 days are dropped (from memory when merging / pushing, from files when written).
 *   Objects (plans, settings): the whole object with the larger updatedAt wins, a tie goes to local. (Two devices
 *   that saved the same object in the same millisecond with different content therefore keep their own versions.)
 *   An updatedAt arriving from GitHub, another tab or a backup is clamped to [0, now + 1 day]; importAll() rejects
 *   values outside that range. Known limit: a device that stays offline for more than 180 days and still holds an
 *   old live copy of a record deleted meanwhile will bring it back, because the tombstone was pruned from GitHub.
 *   A file is only written when GitHub's copy lacks something local (compared by updatedAt per id), so two
 *   devices never rewrite each other's files for nothing. A file never seen on this page load is read and merged
 *   before it is written. A session whose date moves to another year is written to the new year's file and
 *   removed from the old one.
 *   Push: all pulls and pushes run through one queue, so there is at most one request in flight per device
 *   (never two PUTs to one path). A save during a push marks the file pending again and a further PUT follows.
 *   409 / 422 (stale sha): GET, merge, PUT again, 3 attempts in all (2 retries after hooks.backoffMs x n); if the file keeps
 *   changing it stays pending and is tried again on the slow timer. 401 / 403 (not a rate limit): authExpired is
 *   set (and remembered across reloads) and nothing more is sent until configure() succeeds. Network failure,
 *   5xx, 429 or a rate limit: the files stay pending and are retried on the 'online' event, when the page
 *   becomes visible, on the next save and on a timer (hooks.retryMs = 30 s, doubling to 10 minutes).
 *   Pending files survive reloads (calilog_pending) and init() resumes them. When the page is hidden or being
 *   closed the store flushes at once (small bodies use fetch keepalive). Becoming visible, and the window getting
 *   the focus back (a window left open and in view never becomes "visible" again, and would go on working with
 *   what it read hours ago), pull again when the last pull is older than hooks.pullMinGapMs (60 s); the focus
 *   does so at most once in that time even while GitHub is failing. Changes saved
 *   by another tab of the app (storage event) are merged into memory and announced with 'change'.
 *
 * TEST SEAM:  CaliStore._hooks  (plain object, read on every use, so tests can replace members at any time)
 *   now()                    clock in ms (default Date.now); today(), uid() and every updatedAt use it
 *   setTimeout(fn, ms) / clearTimeout(id)   every timer the store sets (debounce, retry, backoff, request timeout)
 *   fetch(url, init)         network (default window.fetch)         storage   a localStorage-like object (default
 *   window.localStorage)     debounceMs 4000, maxWaitMs 30000, backoffMs 500, retryMs 30000, retryMaxMs 600000,
 *   requestTimeoutMs 30000, pullMinGapMs 60000
 * The test file builds a fake GitHub server, fake storage and several independent devices (one vm context each).
 */
(function () {
  'use strict';

  const root = window;
  const PREFIX = 'calilog_';
  const DIR = 'data/cali';
  const API = 'https://api.github.com';
  const ALL_KEYS = ['sessions', 'custom', 'plans', 'settings'];
  const TOMBSTONE_MS = 180 * 24 * 60 * 60 * 1000;
  const KEEPALIVE_MAX = 60000;
  const LABEL = { sessions: 'sessions', custom: 'custom exercises', plans: 'programmes', settings: 'settings' };

  // The one seam for the clock, timers, network and storage (see the header).
  const hooks = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => root.setTimeout(fn, ms),
    clearTimeout: (id) => root.clearTimeout(id),
    fetch: null,            // null = window.fetch
    storage: null,          // null = window.localStorage
    debounceMs: 4000,       // quiet period after a save before pushing
    maxWaitMs: 30000,       // ...but never hold an unsynced save back longer than this
    backoffMs: 500,         // short wait before retry n of a stale-sha conflict (x n)
    retryMs: 30000,         // slow retry after a network failure or 5xx; doubles each time...
    retryMaxMs: 600000,     // ...up to this
    requestTimeoutMs: 30000,
    pullMinGapMs: 60000     // do not pull again on "page visible" sooner than this
  };

  const MSG = {
    storage: 'Your browser is not letting CaliLog save on this device, so new changes are only kept until this page closes. Free some space or leave private browsing.',
    network: 'Could not reach GitHub. Your changes are saved on this device and will sync when you are back online.',
    auth: 'GitHub no longer accepts the saved token. Open Settings and connect again.',
    notFound: 'GitHub could not find the repository or branch. Check the sync details in Settings.',
    limited: 'GitHub asked CaliLog to slow down. Syncing will carry on by itself in a while.',
    conflict: 'GitHub kept refusing an update. CaliLog will try again shortly.',
    internal: 'CaliLog hit a problem while syncing. Your changes are saved on this device and it will try again shortly.',
    server: (s) => 'GitHub had a problem (error ' + s + '). CaliLog will try again shortly.',
    badFile: (f) => 'The file ' + DIR + '/' + f + ' on GitHub is not valid CaliLog data, so it was left alone.',
    corrupt: (k) => 'The saved ' + LABEL[k] + ' on this device could not be read, so that part started empty.'
  };

  // ---------- small helpers ----------
  const noop = () => {};
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const isRec = (v) => isObj(v) && typeof v.id === 'string' && v.id !== '';
  const isArr = (key) => key === 'sessions' || key === 'custom';
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const validDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const pad = (n, w) => { let s = String(n); while (s.length < w) s = '0' + s; return s; };
  const DAY_MS = 24 * 60 * 60 * 1000;
  // An updatedAt from outside (GitHub, another tab, a backup) is clamped to [0, now + 1 day]: a wild value must
  // not win every merge for ever or make the record impossible to stamp higher.
  const sane = (v) => Math.min(Math.max(num(v), 0), hooks.now() + DAY_MS);
  const stamp = (prev) => Math.max(hooks.now(), num(prev) + 1);
  const expired = (deleted, u) => !!deleted && u < hooks.now() - TOMBSTONE_MS;
  const sleep = (ms) => new Promise((resolve) => { hooks.setTimeout(resolve, ms); });

  function defaults(key) {
    if (key === 'plans') return { updatedAt: 0, libVersion: 0, active: 'home', programmes: {} };
    if (key === 'settings') return { updatedAt: 0, startedOn: null, goals: {}, pathLevels: {}, restSound: true, dismissed: {} };
    return [];
  }
  function fileOf(key, rec) {
    return key === 'sessions' ? 'sessions-' + (validDate(rec.date) ? rec.date.slice(0, 4) : '0000') + '.json' : key + '.json';
  }
  function keyOfFile(file) {
    if (/^sessions-\d{4}\.json$/.test(file)) return 'sessions';
    const m = /^(custom|plans|settings)\.json$/.exec(file);
    return m ? m[1] : null;
  }
  // Replace the contents of target with those of source, keeping target's identity.
  // "__proto__" is never copied: JSON text can carry it as an own key, and plain assignment would then set the prototype.
  function assign(target, source) {
    Object.keys(source).forEach((k) => { if (k !== '__proto__') target[k] = source[k]; });
    return target;
  }
  function overwrite(target, source) {
    Object.keys(target).forEach((k) => { if (!own(source, k)) delete target[k]; });
    return assign(target, source);
  }

  // ---------- dates ----------
  function dateStr(d) { return pad(d.getFullYear(), 4) + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2); }
  function today() { return dateStr(new Date(hooks.now())); }
  function parseDate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(NaN);
  }
  function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return dateStr(d); }
  function dow(s) { return parseDate(s).getDay(); }
  function weekStart(s) { return addDays(s, -((dow(s) + 6) % 7)); }

  let uidCount = 0;
  function uid(prefix) {
    uidCount = (uidCount + 1) % 1296;
    const rand = pad(Math.floor(Math.random() * 1679616).toString(36), 4);
    return (prefix || '') + Math.floor(hooks.now()).toString(36) + pad(uidCount.toString(36), 2) + rand;
  }

  // ---------- UTF-8 <-> base64 (TextEncoder / TextDecoder, no btoa so large files are safe) ----------
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_REV = new Uint8Array(128);
  for (let i = 0; i < 64; i++) B64_REV[B64.charCodeAt(i)] = i;
  function toBase64(text) {
    const b = new root.TextEncoder().encode(text);
    const out = [];
    let s = '';
    for (let i = 0; i < b.length; i += 3) {
      const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
      s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
      if (s.length > 8000) { out.push(s); s = ''; }
    }
    out.push(s);
    return out.join('');
  }
  function fromBase64(b64) {
    const clean = String(b64).replace(/[^A-Za-z0-9+/]/g, '');   // drops line breaks and padding
    const len = Math.floor(clean.length * 3 / 4);
    const bytes = new Uint8Array(len);
    const at = (i) => (i < clean.length ? B64_REV[clean.charCodeAt(i)] : 0);
    for (let i = 0, o = 0; i < clean.length; i += 4) {
      const n = (at(i) << 18) | (at(i + 1) << 12) | (at(i + 2) << 6) | at(i + 3);
      if (o < len) bytes[o++] = n >> 16;
      if (o < len) bytes[o++] = (n >> 8) & 255;
      if (o < len) bytes[o++] = n & 255;
    }
    return new root.TextDecoder('utf-8').decode(bytes);
  }

  // ---------- state ----------
  // data is the working copy callers mutate. snap / osnap hold the COMMITTED state: what save() last
  // accepted or a merge brought in. localStorage and the GitHub files are always written from it.
  const data = { sessions: [], custom: [], plans: defaults('plans'), settings: defaults('settings') };
  const snap = { sessions: new Map(), custom: new Map() };   // id -> { id, json, u, file, del, sort }
  const osnap = { plans: null, settings: null };             // { json, u }
  const pending = new Set();        // file names waiting to be pushed
  const dirty = new Map();          // file -> counter, bumped every time the file is marked pending
  const failedWrites = new Set();   // localStorage names whose last write failed
  const corrupt = new Set();        // data keys that could not be read at init
  const listeners = { change: [], sync: [] };
  let remote = new Map();           // file -> { sha, index } as last read or written this page load (absent: sha null)
  let gh = null;                    // { token, owner, repo, branch }
  let meta = { lastSyncAt: null, authExpired: false };
  let storageDown = false;
  let syncError = null;
  let epoch = 0;                    // bumped when the GitHub target changes; stale requests then give up
  let busy = 0;
  let chain = Promise.resolve();
  let pullP = null;
  let pushP = null;
  let pushTimer = null;
  let retryTimer = null;
  let retries = 0;
  let firstDirtyAt = null;
  let lastPullAt = null;
  let attached = false;
  let lastSig = '';

  // ---------- localStorage (never throws) ----------
  function lsGet(name) {
    try { const s = hooks.storage || root.localStorage; return s ? s.getItem(PREFIX + name) : null; }
    catch (e) { storageDown = true; return null; }
  }
  function lsSet(name, value) {
    try {
      const s = hooks.storage || root.localStorage;
      if (!s) throw new Error('no storage');
      s.setItem(PREFIX + name, value);
      failedWrites.delete(name);
      if (!failedWrites.size) storageDown = false;
      return true;
    } catch (e) { failedWrites.add(name); storageDown = true; return false; }
  }
  function lsRemove(name) {
    try { const s = hooks.storage || root.localStorage; if (s) s.removeItem(PREFIX + name); } catch (e) { /* memory only */ }
  }
  function parse(text) { try { return JSON.parse(text); } catch (e) { return undefined; } }

  // ---------- committed snapshots ----------
  function entry(key, rec) {
    const day = validDate(rec.date) ? rec.date : '0000-00-00';
    return {
      id: rec.id, json: JSON.stringify(rec), u: num(rec.updatedAt), file: fileOf(key, rec), del: !!rec.deleted,
      sort: key === 'sessions' ? day + '|' + pad(Math.max(0, Math.floor(num(rec.startedAt))), 15) + '|' + rec.id : rec.id
    };
  }
  function fillDefaults(key) {
    if (!isObj(data[key])) data[key] = {};
    const obj = data[key], def = defaults(key);
    Object.keys(def).forEach((k) => {
      const d = def[k], v = obj[k];
      if (d === null) { if (v === undefined) obj[k] = null; return; }
      if (typeof v !== typeof d || (typeof d === 'object' && !isObj(v)) || (typeof d === 'number' && !isFinite(v))) obj[k] = d;
    });
    return obj;
  }
  function setObjectSnap(key) { osnap[key] = { json: JSON.stringify(data[key]), u: num(data[key].updatedAt) }; }
  function list(key) { if (!Array.isArray(data[key])) data[key] = []; return data[key]; }

  // Bring the committed snapshot of an array key up to date with the working copy; returns the files touched.
  // A record whose content changed gets a newer updatedAt unless the caller already raised it.
  function commitArray(key) {
    const arr = list(key), prev = snap[key], next = new Map(), touched = new Set(), ids = new Set();
    let dropped = 0;
    for (let i = arr.length - 1; i >= 0; i--) {     // junk and repeated ids cannot be stored (the last copy of an id is kept)
      if (!isRec(arr[i]) || ids.has(arr[i].id)) { arr.splice(i, 1); dropped++; } else ids.add(arr[i].id);
    }
    if (dropped && root.console && root.console.error) root.console.error('CaliStore: dropped ' + dropped + ' ' + key + ' entr' + (dropped === 1 ? 'y' : 'ies') + ' without a usable id');
    arr.forEach((rec) => {
      const old = prev.get(rec.id);
      if (old && old.json === JSON.stringify(rec)) { next.set(rec.id, old); return; }
      const u = rec.updatedAt;
      if (typeof u !== 'number' || !isFinite(u) || u > hooks.now() + DAY_MS || (old && u <= old.u)) rec.updatedAt = stamp(old ? old.u : 0);
      const e = entry(key, rec);
      next.set(rec.id, e);
      touched.add(e.file);
      if (old && old.file !== e.file) touched.add(old.file);
    });
    prev.forEach((old, id) => {                     // taken out of the array by hand: put it back (remove() is how to delete)
      if (!next.has(id)) { arr.push(JSON.parse(old.json)); next.set(id, old); }
    });
    snap[key] = next;
    return touched;
  }
  // Same for plans / settings; returns true when the content changed. An unchanged object is left alone
  // (no new updatedAt), so a save that changed nothing can never beat a real edit made on another device.
  function commitObject(key, doStamp) {
    const obj = fillDefaults(key), old = osnap[key];
    if (JSON.stringify(obj) === old.json) return false;
    if (doStamp) obj.updatedAt = stamp(old.u);
    setObjectSnap(key);
    return true;
  }
  function persist(key) {
    let text;
    if (isArr(key)) {
      const parts = [];
      snap[key].forEach((e) => { parts.push(e.json); });
      text = '[' + parts.join(',') + ']';
    } else text = osnap[key].json;
    const ok = lsSet('data_' + key, text);
    if (ok) corrupt.delete(key);
    return ok;
  }
  // Read-merge-write: another tab of the app may have stored records this tab has not heard about yet (the 'storage'
  // event arrives later). Fold what is stored under calilog_data_<key> (or the given text) into memory by the normal
  // merge rules, so writing this tab's state can never replace the other tab's records. True when memory changed.
  function mergeStored(key, touched, text) {
    const raw = text !== undefined ? text : lsGet('data_' + key);
    if (typeof raw !== 'string') return false;
    const value = parse(raw);
    if (isArr(key)) return Array.isArray(value) ? mergeRecords(key, value, touched) : false;
    return isObj(value) ? mergeObject(key, value) : false;
  }
  function savePending() { lsSet('pending', JSON.stringify(Array.from(pending))); }
  function saveMeta() { lsSet('meta', JSON.stringify(meta)); }
  function rewriteFailed(skip) {
    Array.from(failedWrites).forEach((name) => {
      if (name === skip) return;
      if (name.indexOf('data_') === 0 && ALL_KEYS.indexOf(name.slice(5)) >= 0) persist(name.slice(5));
      else if (name === 'pending') savePending();
      else if (name === 'meta') saveMeta();
      else if (name === 'gh' && gh) lsSet('gh', JSON.stringify(gh));
      else failedWrites.delete(name);
    });
    if (!failedWrites.size) storageDown = false;
  }
  function markPending(file) { pending.add(file); dirty.set(file, (dirty.get(file) || 0) + 1); }

  // Drop tombstones older than 180 days from memory (files drop them when they are written).
  function prune(key) {
    const arr = list(key);
    let removed = false;
    for (let i = arr.length - 1; i >= 0; i--) {
      const r = arr[i];
      if (isRec(r) && expired(r.deleted, num(r.updatedAt))) { arr.splice(i, 1); snap[key].delete(r.id); removed = true; }
    }
    snap[key].forEach((e, id) => { if (expired(e.del, e.u)) { snap[key].delete(id); removed = true; } });
    return removed;
  }

  // ---------- merging (sync, import and other tabs all come through here) ----------
  // Put an incoming record in place. A live record that stays live keeps its object identity.
  function adopt(key, i, inc, touched) {
    const arr = list(key), old = snap[key].get(inc.id);
    let rec = inc;
    if (i === undefined || i < 0) arr.push(inc);
    else if (!arr[i].deleted && !inc.deleted) rec = overwrite(arr[i], inc);
    else arr[i] = inc;
    const e = entry(key, rec);
    snap[key].set(rec.id, e);
    if (touched) { touched.add(e.file); if (old && old.file !== e.file) touched.add(old.file); }
  }
  function positions(key) {
    const pos = new Map();
    list(key).forEach((r, i) => { if (isRec(r)) pos.set(r.id, i); });
    return pos;
  }
  // By id: the copy with the larger updatedAt wins, ties stay local. Tombstones are ordinary records.
  function mergeRecords(key, incoming, touched) {
    const arr = list(key), pos = positions(key);
    let changed = false;
    incoming.forEach((inc) => {
      if (!isRec(inc)) return;
      inc.updatedAt = sane(inc.updatedAt);
      const i = pos.get(inc.id), old = snap[key].get(inc.id);
      const localU = Math.max(old ? old.u : -1, i === undefined ? -1 : num(arr[i].updatedAt));
      if (inc.updatedAt <= localU) return;
      if (i === undefined && !old && expired(inc.deleted, inc.updatedAt)) return;
      adopt(key, i, inc, touched);
      if (i === undefined) pos.set(inc.id, arr.length - 1);
      changed = true;
    });
    return changed;
  }
  function mergeObject(key, incoming) {
    incoming.updatedAt = sane(incoming.updatedAt);
    if (num(incoming.updatedAt) <= Math.max(osnap[key].u, num(fillDefaults(key).updatedAt))) return false;
    overwrite(data[key], incoming);
    fillDefaults(key);
    setObjectSnap(key);
    return true;
  }
  function tombstoneOf(key, rec, prevU) {
    const t = { id: rec.id, deleted: true, updatedAt: stamp(Math.max(num(prevU), num(rec.updatedAt))) };
    if (key === 'sessions' && rec.date !== undefined) t.date = rec.date;
    return t;
  }
  // Import with mode 'replace': the incoming list becomes the truth. Records it changes are stamped so the
  // replacement also wins on the user's other devices; live records it leaves out become tombstones.
  function replaceRecords(key, incoming, touched) {
    const arr = list(key), pos = positions(key), seen = new Set();
    let changed = false;
    incoming.forEach((inc) => {
      if (!isRec(inc) || seen.has(inc.id)) return;
      seen.add(inc.id);
      const i = pos.get(inc.id), old = snap[key].get(inc.id);
      if (old && old.json === JSON.stringify(inc)) return;
      const iu = num(inc.updatedAt);
      if (i === undefined && !old) inc.updatedAt = iu || hooks.now();
      else {
        const localU = Math.max(old ? old.u : 0, i === undefined ? 0 : num(arr[i].updatedAt));
        inc.updatedAt = iu > localU ? iu : stamp(localU);
      }
      adopt(key, i, inc, touched);
      if (i === undefined) pos.set(inc.id, arr.length - 1);
      changed = true;
    });
    arr.forEach((r, i) => {
      if (!isRec(r) || seen.has(r.id) || r.deleted) return;
      const old = snap[key].get(r.id);
      adopt(key, i, tombstoneOf(key, r, old ? old.u : 0), touched);
      changed = true;
    });
    return changed;
  }
  function replaceObject(key, incoming) {
    const bare = (o) => JSON.stringify(assign(assign({}, o), { updatedAt: 0 }));
    const old = osnap[key];
    if (bare(assign(defaults(key), incoming)) === bare(JSON.parse(old.json))) return false;
    const iu = num(incoming.updatedAt);
    overwrite(fillDefaults(key), incoming);
    fillDefaults(key);
    data[key].updatedAt = iu > old.u ? iu : stamp(old.u);
    setObjectSnap(key);
    return true;
  }

  // ---------- loading ----------
  function loadKey(key) {
    const raw = lsGet('data_' + key);
    const has = typeof raw === 'string';
    let value = has ? parse(raw) : null;
    if (has && (isArr(key) ? !Array.isArray(value) : !isObj(value))) {
      corrupt.add(key);
      lsSet('corrupt_' + key, raw);        // keep the unreadable text so it is not lost when the key is next saved
      value = null;
    }
    if (isArr(key)) {
      const best = new Map();
      (value || []).forEach((rec) => {
        if (!isRec(rec)) return;
        rec.updatedAt = sane(rec.updatedAt);
        const b = best.get(rec.id);
        if (!b || rec.updatedAt > b.updatedAt) best.set(rec.id, rec);
      });
      const arr = list(key);
      arr.length = 0;
      snap[key] = new Map();
      best.forEach((rec) => {
        if (expired(rec.deleted, rec.updatedAt)) return;
        arr.push(rec);
        snap[key].set(rec.id, entry(key, rec));
      });
    } else {
      if (!isObj(data[key])) data[key] = {};
      overwrite(data[key], assign(defaults(key), value || {}));
      fillDefaults(key);
      data[key].updatedAt = sane(data[key].updatedAt);
      setObjectSnap(key);
    }
  }
  function loadConfig() {
    const c = parse(lsGet('gh') || 'null');
    gh = isObj(c) && str(c.token) && str(c.owner) && str(c.repo)
      ? { token: str(c.token), owner: str(c.owner), repo: str(c.repo), branch: str(c.branch) || 'main' } : null;
  }
  function loadAll() {
    corrupt.clear();
    ALL_KEYS.forEach(loadKey);
    pending.clear();
    dirty.clear();
    const p = parse(lsGet('pending') || '[]');
    if (Array.isArray(p)) p.forEach((f) => { if (typeof f === 'string' && keyOfFile(f)) markPending(f); });
    const m = parse(lsGet('meta') || 'null');
    meta = { lastSyncAt: isObj(m) && num(m.lastSyncAt) ? m.lastSyncAt : null, authExpired: isObj(m) && m.authExpired === true };
    loadConfig();
  }

  // ---------- events and status ----------
  function online() { const n = root.navigator; return !(n && n.onLine === false); }
  function canSync() { return !!gh && !meta.authExpired && online(); }
  function status() {
    return {
      configured: !!gh, online: online(), pending: pending.size, syncing: busy > 0,
      authExpired: !!meta.authExpired, lastSyncAt: meta.lastSyncAt || null,
      lastError: storageDown ? MSG.storage : corrupt.size ? MSG.corrupt(corrupt.values().next().value) : syncError
    };
  }
  function emit(type, arg) {
    listeners[type].slice().forEach((fn) => {
      try { fn(arg); } catch (e) { if (root.console && root.console.error) root.console.error('CaliStore listener failed', e); }
    });
  }
  function emitSync() {
    const s = status(), sig = JSON.stringify(s);
    if (sig !== lastSig) { lastSig = sig; emit('sync', s); }
  }
  function on(type, fn) { if (listeners[type] && typeof fn === 'function' && listeners[type].indexOf(fn) < 0) listeners[type].push(fn); }
  function off(type, fn) {
    const i = listeners[type] ? listeners[type].indexOf(fn) : -1;
    if (i >= 0) listeners[type].splice(i, 1);
  }

  // ---------- public data API ----------
  function save(key, opts) {
    try {
      const o = opts || {};
      let touched;
      if (isArr(key)) touched = commitArray(key);
      else if (key === 'plans' || key === 'settings') touched = new Set(commitObject(key, o.stamp !== false) ? [key + '.json'] : []);
      else return;
      const foreign = mergeStored(key, touched);      // another tab's newer records join ours before we write
      if (foreign && isArr(key)) prune(key);
      const hadFailures = failedWrites.size > 0;
      persist(key);
      if (hadFailures) rewriteFailed('data_' + key);
      if (touched.size) { touched.forEach(markPending); savePending(); }
      if (foreign) emit('change', { keys: [key], source: 'remote' });
      emitSync();
      if (o.now) flush(); else if (pending.size) schedule();
    } catch (e) {
      syncError = 'CaliLog could not save that change (' + String((e && e.message) || e) + ').';
      try { emitSync(); } catch (e2) { /* never throw from save */ }
    }
  }
  function upsert(key, record) {
    if (!isArr(key) || !isRec(record)) return record;
    try {
      const arr = list(key), old = snap[key].get(record.id);
      let i = -1;
      for (let j = 0; j < arr.length && i < 0; j++) if (isRec(arr[j]) && arr[j].id === record.id) i = j;
      record.updatedAt = stamp(Math.max(old ? old.u : 0, i >= 0 ? num(arr[i].updatedAt) : 0));
      if (i >= 0) arr[i] = record; else arr.push(record);
    } catch (e) { /* save() reports problems */ }
    save(key);
    return record;
  }
  function remove(key, id) {
    if (!isArr(key)) return;
    const arr = list(key);
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (!isRec(r) || r.id !== id) continue;
      if (r.deleted) return;
      const old = snap[key].get(id);
      arr[i] = tombstoneOf(key, r, old ? old.u : 0);
      save(key);
      return;
    }
  }
  function live(key) { return list(key).filter((r) => isRec(r) && !r.deleted); }
  function sessions() {
    return live('sessions').sort((a, b) => {
      const da = String(a.date || ''), db = String(b.date || '');
      if (da !== db) return da < db ? -1 : 1;
      return (num(a.startedAt) - num(b.startedAt)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  }
  function custom() { return live('custom'); }
  function get(key, id) { return isArr(key) ? live(key).find((r) => r.id === id) : undefined; }

  // ---------- backup ----------
  function exportAll() {
    return {
      app: 'CaliLog', version: 1, exportedAt: new Date(hooks.now()).toISOString(),
      data: { sessions: clone(sessions()), custom: clone(custom()), plans: clone(fillDefaults('plans')), settings: clone(fillDefaults('settings')) }
    };
  }
  const MAX_IMPORT_LIST = 200;        // most exercises in one session, and most sets of one exercise, a backup may hold
  // updatedAt, when present, must be a finite number from 0 to one day ahead of now.
  const stampOk = (u) => u === undefined || (typeof u === 'number' && isFinite(u) && u >= 0 && u <= hooks.now() + DAY_MS);
  function checkImport(obj) {
    if (!isObj(obj) || obj.app !== 'CaliLog' || !isObj(obj.data) || typeof obj.version !== 'number' || obj.version < 1) return 'That file is not a CaliLog backup.';
    if (obj.version > 1) return 'That backup was made by a newer version of CaliLog. Update the app, then try again.';
    const d = obj.data;
    if (!ALL_KEYS.some((k) => d[k] !== undefined)) return 'That backup has nothing in it.';
    for (const key of ['sessions', 'custom']) {
      if (d[key] === undefined) continue;
      if (!Array.isArray(d[key])) return 'That backup is damaged: the ' + LABEL[key] + ' are not a list.';
      for (let i = 0; i < d[key].length; i++) {
        const r = d[key][i];
        const where = 'That backup is damaged: entry ' + (i + 1) + ' of the ' + LABEL[key];
        if (!isRec(r)) return where + ' has no id.';
        if (!stampOk(r.updatedAt)) return where + ' has a date of last change that cannot be right.';
        if (r.deleted) {
          // A deleted entry needs no content. One that still carries a very long list is refused like any other.
          if (key === 'sessions' && Array.isArray(r.items) && (r.items.length > MAX_IMPORT_LIST || r.items.some((it) => isObj(it) && Array.isArray(it.sets) && it.sets.length > MAX_IMPORT_LIST))) {
            return where + ' is a deleted session that still carries a very long list, which cannot be right.';
          }
          continue;
        }
        if (key === 'sessions' && !validDate(r.date)) return where + ' has no valid date.';
        if (key === 'sessions' && !Array.isArray(r.items)) return where + ' has no list of exercises.';
        if (key === 'sessions' && r.note !== undefined && typeof r.note !== 'string') return where + ' has a note that is not text.';
        if (key === 'sessions') {
          // No real session comes near these sizes; a file that does would only slow the app to a crawl.
          if (r.items.length > MAX_IMPORT_LIST) return where + ' lists more than ' + MAX_IMPORT_LIST + ' exercises, which cannot be right.';
          for (let j = 0; j < r.items.length; j++) {
            const it = r.items[j];
            if (!isObj(it) || typeof it.exerciseId !== 'string' || !it.exerciseId || !Array.isArray(it.sets)) return where + ' has an exercise (number ' + (j + 1) + ') that cannot be read.';
            if (it.sets.length > MAX_IMPORT_LIST) return where + ' has an exercise (number ' + (j + 1) + ') with more than ' + MAX_IMPORT_LIST + ' sets, which cannot be right.';
            if (it.note !== undefined && typeof it.note !== 'string') return where + ' has an exercise note that is not text.';
          }
        }
        if (key === 'custom' && typeof r.name !== 'string') return where + ' has no name.';
      }
    }
    for (const key of ['plans', 'settings']) {
      if (d[key] === undefined) continue;
      if (!isObj(d[key])) return 'That backup is damaged: the ' + LABEL[key] + ' cannot be read.';
      if (!stampOk(d[key].updatedAt)) return 'That backup is damaged: the ' + LABEL[key] + ' have a date of last change that cannot be right.';
    }
    if (d.plans) {
      if (!isObj(d.plans.programmes)) return 'That backup is damaged: the programmes cannot be read.';
      if (d.plans.active !== undefined && d.plans.active !== 'home' && d.plans.active !== 'gym') return 'That backup is damaged: the active programme is not home or gym.';
    }
    return null;
  }
  function importAll(obj, opts) {
    try {
      if (typeof obj === 'string') obj = parse(obj);
      const problem = checkImport(obj);
      if (problem) return { ok: false, message: problem };
      const replace = !!opts && opts.mode === 'replace';
      const src = clone(obj.data), keys = [], touched = new Set();
      const count = (k, one) => { const n = Array.isArray(src[k]) ? src[k].filter((r) => !r.deleted).length : 0; return n + ' ' + one + (n === 1 ? '' : 's'); };
      const summary = count('sessions', 'session') + ' and ' + count('custom', 'custom exercise');
      ALL_KEYS.forEach((key) => {
        if (src[key] === undefined) return;
        let changed;
        if (isArr(key)) changed = replace ? replaceRecords(key, src[key], touched) : mergeRecords(key, src[key], touched);
        else {
          changed = replace ? replaceObject(key, src[key]) : mergeObject(key, src[key]);
          if (changed) touched.add(key + '.json');
        }
        if (changed) keys.push(key);
      });
      if (!keys.length) return { ok: true, message: 'Nothing changed: this device already has everything in that backup.' };
      keys.forEach((key) => { if (isArr(key)) prune(key); persist(key); });
      touched.forEach(markPending);
      savePending();
      emit('change', { keys: keys.slice(), source: 'import' });
      emitSync();
      schedule();
      return { ok: true, message: 'Backup imported. It held ' + summary + '.' };
    } catch (e) {
      return { ok: false, message: 'That file could not be imported.' };
    }
  }

  // ---------- GitHub: requests ----------
  const enc = encodeURIComponent;
  function repoUrl(cfg) { return API + '/repos/' + enc(cfg.owner) + '/' + enc(cfg.repo); }
  function contentsUrl(cfg, file) { return repoUrl(cfg) + '/contents/' + DIR + (file ? '/' + file : '') + '?ref=' + enc(cfg.branch); }
  // Always resolves: { status (0 = no answer), ok, json, text, limited }.
  function ghFetch(cfg, method, url, o) {
    o = o || {};
    const headers = {
      Authorization: 'Bearer ' + cfg.token,
      Accept: o.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    const init = { method: method, headers: headers, cache: 'no-store' };
    if (o.body) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
      if (o.keepalive) init.keepalive = true;
    }
    let timer = null;
    if (typeof root.AbortController === 'function' && hooks.requestTimeoutMs > 0) {
      const ac = new root.AbortController();
      init.signal = ac.signal;
      timer = hooks.setTimeout(() => { timer = null; ac.abort(); }, hooks.requestTimeoutMs);
    }
    const done = (r) => { if (timer !== null) { hooks.clearTimeout(timer); timer = null; } return r; };
    return Promise.resolve()
      .then(() => (hooks.fetch ? hooks.fetch(url, init) : root.fetch(url, init)))
      .then(async (res) => {
        const h = res.headers && typeof res.headers.get === 'function' ? res.headers : null;
        const out = { status: res.status, ok: res.status >= 200 && res.status < 300, json: null, text: null, limited: false };
        out.limited = res.status === 429 || (res.status === 403 && !!h && (h.get('x-ratelimit-remaining') === '0' || h.get('retry-after') != null));
        if (o.raw && out.ok) out.text = await res.text();
        else { try { out.json = await res.json(); } catch (e) { out.json = null; } }
        return out;
      })
      .then(done, () => done({ status: 0, ok: false, json: null, text: null, limited: false }));
  }
  function classify(res) {
    const s = res.status;
    if (s === 409 || s === 422) return 'conflict';
    if (s === 401 || (s === 403 && !res.limited)) return 'auth';
    if (s === 404) return 'missing';
    return 'retry';     // no answer, 5xx, 429 or a rate limit
  }
  // Record why a request failed. Returns 'skip' (carry on with the other files) or 'stop' (end this round).
  function fail(res) {
    const kind = classify(res);
    if (kind === 'conflict') { syncError = MSG.conflict; return 'skip'; }
    if (kind === 'auth') { meta.authExpired = true; saveMeta(); syncError = MSG.auth; }
    else if (kind === 'missing') syncError = MSG.notFound;
    else syncError = res.status === 0 ? MSG.network : res.limited ? MSG.limited : MSG.server(res.status);
    return 'stop';
  }

  // ---------- GitHub: files ----------
  // -> { kind: 'ok', sha, value } | { kind: 'missing' } | { kind: 'bad' } | { kind: 'error', res }
  async function readFile(cfg, file) {
    const url = contentsUrl(cfg, file), key = keyOfFile(file);
    const res = await ghFetch(cfg, 'GET', url);
    if (res.status === 404) return { kind: 'missing' };
    if (!res.ok) return { kind: 'error', res: res };
    if (!isObj(res.json) || typeof res.json.sha !== 'string') return { kind: 'error', res: { status: 0 } };
    let text = '';
    if (typeof res.json.content === 'string' && /\S/.test(res.json.content)) {
      try { text = fromBase64(res.json.content); } catch (e) { return { kind: 'bad' }; }
    } else if (num(res.json.size) > 0) {       // over 1 MB: GitHub leaves "content" empty, so ask for the raw body
      const raw = await ghFetch(cfg, 'GET', url, { raw: true });
      if (!raw.ok || typeof raw.text !== 'string') return { kind: 'error', res: raw.ok ? { status: 0 } : raw };
      text = raw.text;
    }
    let value = isArr(key) ? [] : null;         // an empty file counts as "nothing in it yet"
    if (/\S/.test(text)) {
      value = parse(text);
      if (isArr(key) ? !Array.isArray(value) : !isObj(value)) return { kind: 'bad' };
    }
    return { kind: 'ok', sha: res.json.sha, value: value };
  }
  // Merge one remote file into memory and remember what GitHub holds. Returns the key if memory changed.
  function applyRemote(file, sha, value) {
    const key = keyOfFile(file);
    let changed = false, index = -1;
    if (isArr(key)) {
      index = new Map();
      value.forEach((rec) => {
        if (!isRec(rec)) return;
        const u = sane(rec.updatedAt);
        if (!index.has(rec.id) || u > index.get(rec.id)) index.set(rec.id, u);
      });
      changed = mergeRecords(key, value, null);
    } else if (value) {
      index = sane(value.updatedAt);
      changed = mergeObject(key, value);
    }
    remote.set(file, { sha: sha, index: index });
    return changed ? key : null;
  }
  function afterMerge(keys, source) {
    if (!keys.length) return;
    keys.forEach((key) => { if (isArr(key)) prune(key); persist(key); });
    emit('change', { keys: keys.slice(), source: source });
  }
  function localFiles() {
    const files = new Set(['plans.json', 'settings.json']);
    ['sessions', 'custom'].forEach((key) => snap[key].forEach((e) => { if (!expired(e.del, e.u)) files.add(e.file); }));
    return files;
  }
  // Does GitHub's copy of this file lack something the committed local state has? Compared by updatedAt
  // (never by text), so two devices can never push the same file back and forth.
  function needsWrite(file) {
    const rem = remote.get(file), key = keyOfFile(file);
    if (!rem) return true;
    if (!isArr(key)) return rem.sha ? osnap[key].u > rem.index : (osnap[key].u > 0 || pending.has(file));
    const idx = rem.index;
    let need = false;
    snap[key].forEach((e, id) => {
      if (need || e.file !== file || expired(e.del, e.u)) return;
      if (!idx || !idx.has(id) || e.u > idx.get(id)) need = true;
    });
    // a copy GitHub still has here although the record now lives in another year's file
    if (!need && idx) idx.forEach((u, id) => { const e = snap[key].get(id); if (e && e.file !== file) need = true; });
    return need;
  }
  function fileBody(file) {
    const key = keyOfFile(file);
    if (!isArr(key)) return { text: JSON.stringify(JSON.parse(osnap[key].json), null, 1), index: osnap[key].u };
    const rows = [], index = new Map();
    snap[key].forEach((e) => { if (e.file === file && !expired(e.del, e.u)) rows.push(e); });
    rows.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
    rows.forEach((e) => index.set(e.id, e.u));
    return { text: rows.length ? '[\n' + rows.map((e) => e.json).join(',\n') + '\n]' : '[\n]', index: index };
  }
  // After a merge: queue every file whose GitHub copy is now behind the local state.
  function markStale() {
    const files = localFiles();
    let any = false;
    remote.forEach((v, f) => files.add(f));
    files.forEach((f) => { if (remote.has(f) && !pending.has(f) && needsWrite(f)) { markPending(f); any = true; } });
    if (any) savePending();
  }

  // ---------- sync engine ----------
  let needPull = true;              // no successful pull yet for the current GitHub target
  // Every pull and every push round goes through one queue, so no two of them (and no two PUTs) ever overlap.
  function exclusive(fn) {
    const p = chain.then(() => fn());
    chain = p.then(noop, noop);
    return p;
  }
  function clearTimers() {
    if (pushTimer !== null) { hooks.clearTimeout(pushTimer); pushTimer = null; }
    if (retryTimer !== null) { hooks.clearTimeout(retryTimer); retryTimer = null; }
  }
  function retarget() {             // the GitHub target changed: forget what we knew about the old one
    epoch++;
    remote = new Map();
    needPull = true; lastPullAt = null; retries = 0; firstDirtyAt = null;
    pullP = null; pushP = null; syncError = null;
    clearTimers();
  }
  function pageHidden() { const d = root.document; return !!d && d.visibilityState === 'hidden'; }
  function schedule() {
    if (!canSync()) return;
    const now = hooks.now();
    if (firstDirtyAt === null) firstDirtyAt = now;
    const wait = Math.max(0, Math.min(hooks.debounceMs, firstDirtyAt + hooks.maxWaitMs - now));
    if (pushTimer !== null) hooks.clearTimeout(pushTimer);
    pushTimer = hooks.setTimeout(() => { pushTimer = null; flush(); }, wait);
  }
  function scheduleRetry() {
    if (retryTimer !== null || !canSync()) return;
    const wait = Math.min(hooks.retryMs * Math.pow(2, retries), hooks.retryMaxMs);
    retries++;
    retryTimer = hooks.setTimeout(() => { retryTimer = null; if (needPull) pull(); else flush(); }, wait);
  }

  function flush() {
    if (pushTimer !== null) { hooks.clearTimeout(pushTimer); pushTimer = null; }
    if (!pending.size || !canSync()) { firstDirtyAt = null; return Promise.resolve(); }
    if (!pushP) {
      const p = exclusive(pushRound).then((result) => {
        if (pushP === p) pushP = null;
        // a save that slipped in while the round was finishing must not be left behind
        return result === 'ok' && pending.size && canSync() ? flush() : undefined;
      }, noop);
      pushP = p;
    }
    return pushP;
  }
  // Push every pending file, one PUT at a time. -> 'ok' | 'skip' (a file is stuck) | 'stop' (gave up for now)
  async function pushRound() {
    const my = epoch, skipped = new Set();
    let result = 'ok';
    busy++;
    firstDirtyAt = null;
    emitSync();
    try {
      for (;;) {
        let file = null;
        pending.forEach((f) => { if (file === null && !skipped.has(f)) file = f; });
        if (file === null) break;
        if (my !== epoch || !canSync()) { result = 'stop'; break; }
        const r = await pushOne(file, my);
        if (r === 'stop') { result = 'stop'; break; }
        if (r === 'skip') { skipped.add(file); result = 'skip'; }
      }
    } catch (e) {
      result = 'stop';
      syncError = MSG.internal;
      if (root.console && root.console.error) root.console.error('CaliStore: push failed', e);
    }
    busy--;
    if (result === 'ok') { retries = 0; if (!pending.size && !needPull) syncError = null; }
    else if (my === epoch && pending.size) scheduleRetry();
    emitSync();
    return result;
  }
  async function pushOne(file, my) {
    const cfg = gh, key = keyOfFile(file);
    let tries = 0;
    for (;;) {
      if (!remote.has(file)) {                  // never write blind: read and merge GitHub's copy first
        const r = await fetchFile(cfg, file, my);
        if (r !== 'ok') return r;
      }
      if (isArr(key) && prune(key)) persist(key);
      if (!needsWrite(file)) { pending.delete(file); savePending(); return 'ok'; }
      const seq = dirty.get(file), body = fileBody(file), rem = remote.get(file);
      const payload = { message: 'CaliLog: update ' + file, content: toBase64(body.text), branch: cfg.branch };
      if (rem.sha) payload.sha = rem.sha;
      const keepalive = pageHidden() && payload.content.length < KEEPALIVE_MAX;
      const res = await ghFetch(cfg, 'PUT', contentsUrl(cfg, file), { body: payload, keepalive: keepalive });
      if (my !== epoch) return 'stop';
      if (res.ok) {
        const sha = isObj(res.json) && isObj(res.json.content) && typeof res.json.content.sha === 'string' ? res.json.content.sha : null;
        if (sha) remote.set(file, { sha: sha, index: body.index }); else remote.delete(file);
        if (dirty.get(file) === seq) { pending.delete(file); savePending(); }   // otherwise a newer save is waiting: the round pushes again
        meta.lastSyncAt = hooks.now();
        saveMeta();
        return 'ok';
      }
      if (classify(res) === 'conflict' && tries < 2) {    // 3 PUTs at most: the first and two retries    // stale sha: read, merge, write again
        tries++;
        remote.delete(file);
        await sleep(hooks.backoffMs * tries);
        if (my !== epoch) return 'stop';
        continue;
      }
      return fail(res);
    }
  }
  async function fetchFile(cfg, file, my) {
    const r = await readFile(cfg, file);
    if (my !== epoch) return 'stop';
    if (r.kind === 'missing') { remote.set(file, { sha: null, index: null }); return 'ok'; }
    if (r.kind === 'bad') { syncError = MSG.badFile(file); return 'skip'; }
    if (r.kind === 'error') return fail(r.res);
    const key = applyRemote(file, r.sha, r.value);
    if (key) { afterMerge([key], 'remote'); markStale(); }
    return 'ok';
  }

  function pull() {
    if (pullP) return pullP;
    if (!canSync()) return Promise.resolve(false);
    const settle = (changed) => { if (pullP === p) pullP = null; return changed === true; };
    const p = exclusive(pullRound).then(settle, settle);
    pullP = p;
    return p;
  }
  async function pullRound() {
    const my = epoch;
    if (!canSync()) return false;
    let out = { ok: false, changed: false, stop: true };
    busy++;
    emitSync();
    try { out = await pullFiles(my); } catch (e) {
      syncError = MSG.internal;
      if (root.console && root.console.error) root.console.error('CaliStore: pull failed', e);
    }
    busy--;
    if (my !== epoch) { emitSync(); return out.changed; }
    needPull = !out.ok;
    if (!out.stop && pending.size && canSync()) await pushRound();
    else {
      if (!out.ok) scheduleRetry();
      else if (!pending.size) syncError = null;
      emitSync();
    }
    return out.changed;
  }
  // List data/cali, read every file that changed since we last saw it, merge, and queue what GitHub lacks.
  async function pullFiles(my) {
    const cfg = gh, changed = [], listed = new Map();
    const res = await ghFetch(cfg, 'GET', contentsUrl(cfg, ''));
    if (my !== epoch) return { ok: false, changed: false, stop: true };
    if (res.ok && Array.isArray(res.json)) {
      res.json.forEach((e) => {
        if (isObj(e) && e.type === 'file' && typeof e.name === 'string' && keyOfFile(e.name) && typeof e.sha === 'string') listed.set(e.name, e.sha);
      });
    } else if (res.status !== 404) {            // 404 = the folder does not exist yet
      return { ok: false, changed: false, stop: fail(res.ok ? { status: 0 } : res) === 'stop' };
    }
    const names = Array.from(listed.keys()).filter((n) => !(remote.has(n) && remote.get(n).sha === listed.get(n)));
    const results = await Promise.all(names.map((n) => readFile(cfg, n)));
    if (my !== epoch) return { ok: false, changed: false, stop: true };
    let ok = true, stop = false;
    names.forEach((n, i) => {
      const r = results[i];
      if (r.kind === 'ok') {
        const key = applyRemote(n, r.sha, r.value);
        if (key && changed.indexOf(key) < 0) changed.push(key);
      } else if (r.kind === 'missing') remote.set(n, { sha: null, index: null });
      else {
        ok = false;
        if (r.kind === 'bad') syncError = MSG.badFile(n); else if (fail(r.res) === 'stop') stop = true;
      }
    });
    const known = localFiles();
    remote.forEach((v, f) => known.add(f));
    known.forEach((f) => { if (!listed.has(f)) remote.set(f, { sha: null, index: null }); });
    afterMerge(changed, 'remote');
    markStale();
    if (ok) {
      lastPullAt = hooks.now();
      meta.lastSyncAt = lastPullAt;
      saveMeta();
    }
    return { ok: ok, changed: changed.length > 0, stop: stop };
  }

  // ---------- browser events ----------
  function wake(force) {
    emitSync();
    if (!canSync()) return;
    retries = 0;
    if (retryTimer !== null) { hooks.clearTimeout(retryTimer); retryTimer = null; }
    if (force || needPull || lastPullAt === null || hooks.now() - lastPullAt >= hooks.pullMinGapMs) pull(); else flush();
  }
  /* The window got the focus back. Unlike "visible again" that happens with every click into the window, so it only
     acts when a look at GitHub is due (as wake() decides it), and then at most once in hooks.pullMinGapMs whether or
     not that look succeeds: a GitHub that is failing or asking to slow down must not get one request per click. A
     focus that finds nothing due does nothing at all, so it cannot hold back the next one that does. */
  let lastFocusAt = null;
  function onFocus() {
    const now = hooks.now();
    if (!(needPull || lastPullAt === null || now - lastPullAt >= hooks.pullMinGapMs)) return;
    if (lastFocusAt !== null && now >= lastFocusAt && now - lastFocusAt < hooks.pullMinGapMs) return;
    lastFocusAt = now;
    wake(false);
  }
  function onStorage(ev) {          // another tab of the app saved something
    try {
      if (!ev || typeof ev.key !== 'string' || ev.key.indexOf(PREFIX) !== 0) return;
      const name = ev.key.slice(PREFIX.length);
      if (name === 'gh') {
        const m = parse(lsGet('meta') || 'null');
        retarget();
        loadConfig();
        meta.authExpired = isObj(m) && m.authExpired === true;
        emitSync();
        if (canSync()) pull();
        return;
      }
      const key = name.indexOf('data_') === 0 ? name.slice(5) : '';
      if (ALL_KEYS.indexOf(key) < 0 || typeof ev.newValue !== 'string') return;
      let changed = mergeStored(key, null, ev.newValue);
      if (mergeStored(key, null)) changed = true;       // and whatever is stored now (a third tab may have written since)
      if (changed) {
        if (isArr(key)) prune(key);
        persist(key);                                   // so storage holds the merged state, not just the other tab's
        emit('change', { keys: [key], source: 'remote' });
      }
    } catch (e) { /* unreadable: ignore */ }
  }
  function attach() {
    if (attached) return;
    attached = true;
    try {
      if (typeof root.addEventListener === 'function') {
        root.addEventListener('online', () => wake(true));
        root.addEventListener('offline', () => emitSync());
        root.addEventListener('focus', onFocus);
        root.addEventListener('pagehide', () => { flush(); });
        root.addEventListener('storage', onStorage);
      }
      const doc = root.document;
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') flush(); else wake(false); });
      }
    } catch (e) { /* no events: saves and timers still sync */ }
  }

  // ---------- setup ----------
  let loaded = false;
  function init() {
    if (!loaded) {
      loaded = true;
      try { loadAll(); } catch (e) { storageDown = true; }
      retarget();
    } else {
      // Called again: memory is NOT reloaded (records that could not be written to storage would be lost). Only
      // what another tab stored is folded in, failed storage writes are retried, and a pull is started.
      try {
        const touched = new Set(), keys = [];
        ALL_KEYS.forEach((key) => { if (mergeStored(key, touched)) keys.push(key); });
        keys.forEach((key) => { if (isArr(key)) prune(key); persist(key); });
        if (touched.size) { touched.forEach(markPending); savePending(); }
        rewriteFailed();
        if (keys.length) emit('change', { keys: keys.slice(), source: 'remote' });
      } catch (e) { /* carry on with what is in memory */ }
    }
    attach();
    lastSig = '';
    emitSync();
    if (canSync()) pull();          // background: not awaited
    return Promise.resolve();
  }
  function config() {
    return { owner: gh ? gh.owner : '', repo: gh ? gh.repo : '', branch: gh ? gh.branch : '', hasToken: !!(gh && gh.token) };
  }
  async function configure(input) {
    const no = (message) => ({ ok: false, message: message });
    try {
      const inp = input || {};
      let owner = str(inp.owner), repo = str(inp.repo);
      const pasted = /^(?:https?:\/\/github\.com\/)?([^\/\s]+)\/([^\/\s]+?)(?:\.git)?\/?$/i.exec(repo);
      if (pasted) { owner = pasted[1]; repo = pasted[2]; }      // "owner/repo" or the repository's web address
      const cand = { token: str(inp.token) || (gh ? gh.token : ''), owner: owner, repo: repo, branch: str(inp.branch) };
      if (!cand.token) return no('Enter your GitHub token first.');
      if (!owner || !repo) return no('Enter the GitHub user name and the repository name.');
      const name = owner + '/' + repo;
      const res = await ghFetch(cand, 'GET', repoUrl(cand));
      if (res.status === 0) return no('Could not reach GitHub. Check your connection and try again.');
      if (res.status === 401) return no('GitHub did not accept that token. Check you copied all of it and that it has not expired.');
      if (res.status === 404) return no('GitHub could not find ' + name + '. Check the names, and that the token is allowed to use that repository.');
      if (res.limited) return no(MSG.limited);
      if (res.status === 403) return no('That token is not allowed to use ' + name + '. Give it read and write access to the repository contents.');
      if (!res.ok || !isObj(res.json)) return no('GitHub had a problem (error ' + res.status + '). Try again in a minute.');
      if (isObj(res.json.permissions) && res.json.permissions.push === false) {
        return no('That token can read ' + name + ' but cannot save to it. Give it read and write access to the repository contents.');
      }
      // A training log must never be written where anyone can read it. GitHub answers "private": true or false for
      // every repository; anything but a clear "true" stops here. (Checked when connecting, not on later syncs.)
      if (res.json.private === false) {
        return no(name + ' is a public repository, so anyone could read your training log there. Use a private repository instead.');
      }
      if (res.json.private !== true) {
        return no('GitHub did not say whether ' + name + ' is private, so CaliLog will not save your training log there. Try again in a minute.');
      }
      const main = str(res.json.default_branch);
      if (!cand.branch) cand.branch = main || 'main';
      else if (cand.branch !== main) {
        const b = await ghFetch(cand, 'GET', repoUrl(cand) + '/branches/' + enc(cand.branch));
        if (b.status === 0) return no('Could not reach GitHub. Check your connection and try again.');
        if (b.status === 404) return no('There is no branch called ' + cand.branch + ' in ' + name + '.');
      }
      retarget();
      gh = cand;
      meta.authExpired = false;
      meta.lastSyncAt = null;
      lsSet('gh', JSON.stringify(gh));
      saveMeta();
      emitSync();
      await pull();                 // read, merge and push what GitHub lacks
      await flush();
      if (meta.authExpired) return no('GitHub let CaliLog read ' + name + ' but refused to save to it. Give the token read and write access to the repository contents, then connect again.');
      if (syncError) return { ok: true, message: 'Connected to ' + name + ', but the first sync did not finish. ' + syncError };
      return { ok: true, message: 'Connected to ' + name + '. Your training log now syncs with GitHub.' };
    } catch (e) {
      return no('Something went wrong while connecting. Try again.');
    }
  }
  function disconnect() {
    retarget();
    gh = null;
    meta.authExpired = false;
    meta.lastSyncAt = null;
    lsRemove('gh');
    saveMeta();
    emitSync();
  }

  root.CaliStore = {
    data: data, _hooks: hooks,
    init: init, save: save, upsert: upsert, remove: remove, sessions: sessions, custom: custom, get: get,
    flush: flush, pull: pull, on: on, off: off, status: status, config: config, configure: configure, disconnect: disconnect,
    exportAll: exportAll, importAll: importAll,
    uid: uid, today: today, dateStr: dateStr, parseDate: parseDate, addDays: addDays, weekStart: weekStart, dow: dow
  };
})();
