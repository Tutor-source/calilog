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
 *   plans and settings are merged PIECE BY PIECE (see SYNC RULES). The store keeps when each piece last changed; in
 *   storage, on GitHub and in a backup that sits in the object under "_sync". data.plans / data.settings never
 *   contain "_sync".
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
 *   calilog_legacy_<key>, calilog_seen_<key>   (plans, settings) the last copy this device read that a version without
 *                        this bookkeeping had written: one with no "_sync" at all (legacy) and one that hands on a
 *                        "_sync" it did not write (seen). Reading rule 2 below compares the next such copy with it.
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
 *         objects  each PIECE whose value changed gets the time now (and data[key].updatedAt = now); pieces that did
 *                  not change keep their time, so a save claims "newer" only for what it changed. A no-op save sends
 *                  nothing, and neither does a change that is put back before it was sent.
 *       It writes localStorage at once, marks the affected files pending and schedules a push after a quiet
 *       period (hooks.debounceMs, 4000 ms; saves that never pause are still pushed every hooks.maxWaitMs, 30 s).
 *       opts.now === true pushes immediately instead of waiting. Time is always read from hooks.now, and an
 *       updatedAt is always larger than the record's previous one, so edits made within one millisecond still order.
 *       opts.stamp === false (plans / settings only) saves the changed pieces WITHOUT claiming the time now, and
 *       without raising updatedAt. USE IT FOR WHAT THE APP FILLS IN BY ITSELF: seeding defaults or library upgrades
 *       (filling plans from CaliLib.PROGRAMMES on first run), the start date taken from the first logged session.
 *       Such a piece is dated one millisecond after the value it replaces: it wins over that value, so it reaches
 *       the other devices, and it loses to any change a person made to that piece since that value was set, on
 *       whichever device and however long before this fill-in. In a plan or settings object that nobody has changed
 *       yet (a device that has only its defaults) it keeps time 0: a default, not an edit (see "Defaults" in SYNC
 *       RULES). A device still on the version before stamps what its app fills in like any other edit.
 *       A normal save on a device that has not pulled yet still claims "newest" for the pieces it changed.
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
 *       Live records only, deep copies, no token. plans and settings carry their "_sync" (the time of each piece), so
 *       that merging the backup in later cannot make a value look newer than it is.
 *   importAll(objOrJsonText, { mode:'merge'|'replace' }) -> { ok, message }   Validates the whole file first
 *       (app 'CaliLog', version 1, lists of records with ids and a sane updatedAt, sessions with a valid date, a text
 *       note and items that each have an exerciseId and a sets list, custom with a name, plans with a programmes
 *       object and an active of home or gym, settings an object); anything wrong returns { ok:false, message } and changes nothing. 'merge' (the default) follows
 *       the sync rules below; for plans / settings that is piece by piece: a piece the file changed later than this
 *       device did is taken, a piece only this device has stays, and a piece that already has the file's value keeps
 *       the time it has here. A backup without "_sync" (made by the version before) has no time per piece: every
 *       piece it holds counts as changed at the backup's updatedAt. On a device whose plan is nothing but defaults (a
 *       new device) the plan of a backup is taken as a whole instead, as a copy from GitHub would be.
 *       'replace' makes the file the truth: file records win and are re-stamped if needed
 *       so the replacement also wins on the user's other devices, live records not in the file become tombstones,
 *       plans / settings in the file replace the local ones as a whole. Emits one 'change' { keys, source:'import' } with
 *       the keys that changed (none if nothing changed), then syncs in the background.
 *   uid(prefix) -> string   prefix + base-36 time + counter + random (collision safe across devices and reloads).
 *   today() -> 'YYYY-MM-DD' (local time, computed on every call)   dateStr(Date) -> 'YYYY-MM-DD'
 *   parseDate(str) -> Date at local midnight   addDays(str, n) -> str   weekStart(str) -> the Monday of that
 *   week   dow(str) -> 0..6 (0 = Sunday)
 *
 * GITHUB LAYOUT (Contents API, in its own folder so that other apps can share the repository)
 *   data/cali/sessions-<YYYY>.json  one file per calendar year of session.date (a session with no valid date
 *                                   goes to sessions-0000.json), data/cali/custom.json, plans.json, settings.json
 *   Arrays: "[", one JSON record per line separated by ",", "]" (small diffs). Objects: JSON.stringify(obj, null, 1),
 *   where obj is the object as the app has it followed by "_sync": { v: 1, u, z, f: { "<path>": "<time>:<hash>" } }
 *   (u: the updatedAt this "_sync" was written for; z: the floor; f: the pieces. A removed piece is "<time>:").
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
 *   Objects (plans, settings) merge PIECE BY PIECE, so two devices that change different things never undo each
 *   other, whichever of them has not pulled yet, was offline, or saved last.
 *     Pieces. settings: each key, and each entry of goals, pathLevels and dismissed. plans: each key; below
 *     programmes each key of a programme, each entry of its slotSeq, the order of its days, the weekdays of its days
 *     (ONE piece, so a week is never half moved), each key of a day, the order of a day's items, and each item by its
 *     slot (exercise, target and note travel together). Anything not shaped like that is one piece as a whole.
 *     Each piece has a time (when it last changed) and the hash of its value. Merging takes, per piece, the later
 *     time. At the very same time a value beats null, null beats "removed", then the larger hash wins: a fixed rule,
 *     so every device ends on the same value. A removed piece keeps its time for 180 days, so a stale copy cannot bring
 *     it back. A "floor" time says since when everything that is not listed counts as not there; a device that merges
 *     a whole copy with a later floor takes that floor.
 *     An object without any key has no piece, so it does not travel until it has one (a programme of {} stays local).
 *     The order of a day's items: an item the winning order does not name (added on another device meanwhile) is
 *     placed where new exercises go, in front of the cool-down routine or else at the end (several: by slot name, as
 *     text). Adding or removing an item does not count as a change of the order (it keeps its time), whoever did it,
 *     so it never undoes a reordering made elsewhere. A day the winning order of days does not name is dropped (no
 *     screen adds or reorders days today).
 *     Added exercises: CaliLogic names an added slot <day>-x<n>-<tag>, where the tag is worked out from the exercise.
 *     Two devices that each add an exercise to the same day before syncing therefore keep both when the exercises
 *     differ, and have one slot (the later add wins, as for any piece) when both added the same exercise. If their
 *     counts n differ, because one of them had added something else to that day first, the same exercise is there
 *     twice and one can be removed. (An app version before that named them <day>-x<n> whatever the exercise: two
 *     devices on such a version use the same slot for different exercises, and the later one has it.)
 *     Known limit: an exercise that was removed on one device and comes back through a later edit elsewhere can land
 *     where new exercises go instead of in its old place.
 *     Defaults are not edits. What the app fills in by itself in a plan nobody has changed yet has time 0 (see save,
 *     opts.stamp). A plan that holds nothing but such defaults (a new device, a browser that lost its storage) is
 *     never merged into another plan and never written over a file that is there, and it gives way as a whole to a
 *     whole copy that somebody has worked with. A single default (time 0) is never added to a plan that lacks it,
 *     and goes when a whole copy lacks it. So a new device cannot bring back an exercise that was removed, however
 *     long ago, nor put the defaults of its own library into the plan the owner has.
 *     Known limit, TO BE CLOSED BEFORE CaliLib.PROGRAMMES CHANGES: a new device whose plan was edited before its first
 *     sync is not "nothing but defaults". Its untouched defaults then meet the owner's untouched defaults piece by
 *     piece at time 0. With one library everywhere that changes nothing; with two different libraries the larger
 *     hash wins per piece and a default that only one side has goes, on every device. It cannot happen to a plan that
 *     has a floor (a plan that was changed under the version before and then taken over has one).
 *     Reading a copy from outside (GitHub, another tab, this device's storage at start). "_sync".u is the updatedAt
 *     that "_sync" was written for.
 *       1. "_sync" describes the copy (u is the copy's updatedAt, every value has its recorded hash, nothing recorded
 *          is missing): a version that keeps "_sync" wrote it, and every piece has its recorded time.
 *       Otherwise a version that does not keep "_sync" wrote the copy (the one before this rule: it hands "_sync" on
 *       as an unknown key and saves its whole object). The copy is that device's whole state at its updatedAt:
 *       2. when this device remembers the last such copy of the same descent (neither has a "_sync":
 *          calilog_legacy_<key>; both hand on the same "_sync": calilog_seen_<key>), what differs from the remembered
 *          copy was changed at the new copy's updatedAt, a value that was put back included. The rest says nothing
 *          (beyond the times "_sync" records for values that are still as recorded).
 *       3. with a "_sync" and no such memory: a value that no longer has its recorded hash, is new or is gone was
 *          changed at the copy's updatedAt; the rest has its recorded time.
 *       4. without "_sync" and without memory: the object as a whole is what was true at its updatedAt (every piece
 *          has that time, and it is the floor).
 *       In 2 and 3 an order of items that only gained or lost items did not change, as long as an item that came
 *       stands where new items go (3 tells by the recorded hash, for up to two lost items).
 *     The copy the version before left in this device's storage is taken over at the first start, by rule 4 (or 3),
 *     which changes nothing that is shown and sends nothing; it is remembered for rule 2, and storage gets the new
 *     form with the next change or merge. If that copy still held a change that had not been sent (its file is in
 *     calilog_pending), its pieces are dated at this device's last contact with GitHub instead: what other devices
 *     changed since then wins piece by piece, and the unsent change wins wherever nobody else touched the same piece.
 *     (Two limits. "Contact" is also a write of another file, so a change made elsewhere between this device's last
 *     read and such a write is not protected in that exchange. And when two devices each take the update with
 *     something unsent, the unsent change of the one whose last contact was earlier can be lost.)
 *     Settings that were never stored are compared with the defaults (rule 2).
 *     A backup merged in is read by rule 1, 3 or 4, sets no floor and brings only values that differ; on a device
 *     whose plan is nothing but defaults its plan is taken as a whole (see importAll).
 *     updatedAt of the object is kept for versions that only know the whole-object rule: it never goes down, and a
 *     copy written over GitHub's always has a larger one than the copy it replaces (one more, not "now": a merge is
 *     not an edit, and an old device that has saved since must keep looking newer, so that it sends its change).
 *     NEXT TO A DEVICE ON THE VERSION BEFORE (whole object, larger updatedAt wins; an equal one is ignored). This
 *     version reads its copies by rules 2 to 4, keeps what such a copy lacks, and writes the merged object back; the
 *     old device takes it and both hold the same. That keeps much more than two old devices did, and not everything.
 *     What cannot be helped while a device is still on that version:
 *       - it drops its own change that it has not sent yet when another device saved later (its own rule);
 *       - when it has not fetched since before this device's last saves on the old version, the pieces in which its
 *         stale copy differs from the copy this device remembers count as changed by it: they go back to what it
 *         has, a later change made here to one of those pieces included;
 *       - what its app fills in by itself (the start date) is stamped like an edit;
 *       - a backup restored or merged ON it is a whole-object write that may hand on the "_sync" stored in the
 *         backup, which this version can then read as "nothing changed": import only on devices that have this version;
 *       - a change made on the old version and still unsent when the device takes the update gives way, where the two
 *         differ, to a copy that an old device wrote in the meantime;
 *       - when its clock runs behind (or two saves fall in the very same millisecond) it can ignore the merged object
 *         and go on showing its own until it saves again; if it fetches a newer copy first, that change is gone;
 *       - two or more devices still on that version hand on the same "_sync", so their copies cannot be told apart:
 *         a change one of them sent is undone when another of them, which had not fetched it, saves.
 *     Not done: the remembered copies are read from storage only at start. A second tab of this version therefore
 *     does not know a copy that another tab remembered, and next to an old device it can count an earlier change of
 *     that device as a new one (reloading the tab cures it).
 *   An updatedAt (or the time of a piece) arriving from GitHub, another tab or a backup is clamped to [0, now + 1 day]; importAll() rejects
 *   an updatedAt outside that range (the times of pieces inside a backup's "_sync" are clamped, not checked). Known limit: a device that stays offline for more than 180 days and still holds an
 *   old live copy of a record deleted meanwhile will bring it back, because the tombstone was pruned from GitHub.
 *   A file is only written when GitHub's copy lacks something local (arrays: compared by updatedAt per id; plans /
 *   settings: by the value of each piece, so copies that hold the same values are in step whatever their times), so two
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
  const SYNC = '_sync';             // the key under which a stored plans / settings object keeps the times of its pieces
  const FORMAT = 1;                 // the layout of that bookkeeping; a copy with another number is read as one without it
  const ENTRY_MAPS = ['goals', 'pathLevels', 'dismissed'];    // settings keys whose entries are pieces of their own
  const WEEK = '~week';             // path segment of a programme's weekdays; no escaped key can look like this
  const NOTHING = '';               // the hash of a piece that is not there (removed)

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
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function sameMap(a, b) {
    if (a.size !== b.size) return false;
    let same = true;
    a.forEach((v, k) => { if (same && b.get(k) !== v) same = false; });
    return same;
  }

  // ---------- the pieces of plans and settings (see SYNC RULES in the header) ----------
  // The JSON text of a value with its keys in sorted order, so two copies of one value always give the same text (and
  // the same hash) however their keys happen to be ordered. Follows JSON.stringify otherwise: undefined for what JSON
  // cannot hold, null for such an entry of a list, keys without a value left out. "__proto__" keys are left out too.
  function canon(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (typeof v.toJSON === 'function') return canon(v.toJSON());
    let s = '';
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) { const e = canon(v[i]); s += (i ? ',' : '') + (e === undefined ? 'null' : e); }
      return '[' + s + ']';
    }
    Object.keys(v).sort().forEach((k) => {
      const e = k === '__proto__' ? undefined : canon(v[k]);
      if (e !== undefined) s += (s ? ',' : '') + JSON.stringify(k) + ':' + e;
    });
    return '{' + s + '}';
  }
  // A short fingerprint of a text (53 bits, base 36; never empty). Not for security: it only has to tell two values of
  // one piece apart, and to give every device the same answer.
  function hashOf(text) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  const NULL_HASH = hashOf('null');
  // A key as one segment of a path ("/" separates segments, so it is written "~1", and "~" is written "~0").
  const esc = (s) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');
  const unesc = (s) => s.replace(/~1/g, '/').replace(/~0/g, '~');
  // The ids of a list of plain objects that each carry their own non-empty text id; null when the list is not like that.
  function keyed(list, idKey) {
    if (!Array.isArray(list)) return null;
    const ids = [], seen = new Set();
    for (let i = 0; i < list.length; i++) {
      const id = isObj(list[i]) ? list[i][idKey] : undefined;
      if (typeof id !== 'string' || !id || id === '__proto__' || seen.has(id)) return null;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }
  /* The pieces of a plans / settings object: Map path -> value (the values are references into obj, not copies).
     settings   every key is one piece; the entries of goals, pathLevels and dismissed are pieces of their own.
     plans      every key is one piece, and below programmes: every key of a programme; every entry of its slotSeq;
                "days" = the order of its days ({ order: [ids] }); "~week" = the weekday of each day as ONE piece, so a
                week can never end up half moved; every key of a day; "items" = the order of a day's items; and each
                item, by its slot, as one piece (exercise, target and note travel together).
     Whatever is not shaped like that (a programme that is no object, days without ids, twin slots) is one piece as a
     whole ({ raw: ... } where an order would stand). updatedAt and "__proto__" keys are never pieces. */
  function flatten(key, obj) {
    const out = new Map();
    const put = (path, v) => { if (v !== undefined) out.set(path, v); };
    const entries = (path, map) => { Object.keys(map).forEach((k) => { if (k !== '__proto__') put(path + '/' + esc(k), map[k]); }); };
    Object.keys(obj).forEach((k) => {
      if (k === 'updatedAt' || k === SYNC || k === '__proto__') return;
      const v = obj[k];
      if (key === 'settings' && ENTRY_MAPS.indexOf(k) >= 0 && isObj(v)) entries(esc(k), v);
      else if (key === 'plans' && k === 'programmes' && isObj(v)) {
        Object.keys(v).forEach((pid) => { if (pid !== '__proto__') flattenProgramme(put, entries, 'programmes/' + esc(pid), v[pid]); });
      } else put(esc(k), v);
    });
    return out;
  }
  function flattenProgramme(put, entries, base, prog) {
    if (!isObj(prog)) { put(base, prog); return; }
    Object.keys(prog).forEach((k) => {
      if (k === '__proto__') return;
      const v = prog[k];
      if (k === 'slotSeq' && isObj(v)) entries(base + '/slotSeq', v);
      else if (k === 'days' && v !== undefined) flattenDays(put, base, v);
      else put(base + '/' + esc(k), v);
    });
  }
  function flattenDays(put, base, days) {
    const ids = keyed(days, 'id');
    if (!ids) { put(base + '/days', { raw: days }); return; }
    put(base + '/days', { order: ids });
    const week = {};
    let hasWeek = false;
    days.forEach((day) => {
      const dp = base + '/days/' + esc(day.id);
      Object.keys(day).forEach((k) => {
        const v = day[k];
        if (k === 'id' || k === '__proto__' || v === undefined) return;
        if (k === 'dow') { week[day.id] = v; hasWeek = true; return; }
        if (k !== 'items') { put(dp + '/' + esc(k), v); return; }
        const slots = keyed(v, 'slot');
        put(dp + '/items', slots ? { order: slots } : { raw: v });
        if (slots) v.forEach((it) => put(dp + '/items/' + esc(it.slot), it));
      });
    });
    if (hasWeek) put(base + '/' + WEEK, week);
  }
  // Map path -> canonical JSON text of each piece.
  function texts(flat) {
    const out = new Map();
    flat.forEach((v, path) => { const s = canon(v); if (s !== undefined) out.set(path, s); });
    return out;
  }
  // The object a set of pieces makes up: the reverse of flatten (without updatedAt). Map path -> value.
  function build(key, vals) {
    const out = {}, made = new Set(), progs = new Map();
    const set = (obj, k, v) => { if (k !== '__proto__') obj[k] = v; };
    const mapOf = (k) => { if (!made.has(k)) { made.add(k); out[k] = {}; } return out[k]; };   // entries win over a whole value
    Array.from(vals.keys()).sort().forEach((path) => {
      const s = path.split('/'), v = vals.get(path), top = unesc(s[0]);
      if (s.length === 1) { if (!made.has(top)) set(out, top, v); return; }
      if (key === 'settings') { if (s.length === 2 && ENTRY_MAPS.indexOf(top) >= 0) set(mapOf(top), unesc(s[1]), v); return; }
      if (top !== 'programmes') return;
      const pid = unesc(s[1]);
      let g = progs.get(pid);
      if (!g) progs.set(pid, g = { whole: undefined, isWhole: false, parts: false, keys: {}, seq: null, week: null, days: null, dayKeys: new Map(), marks: new Map(), items: new Map() });
      if (s.length === 2) { g.whole = v; g.isWhole = true; return; }
      const sub = s[2];
      if (s.length === 3) {
        g.parts = true;
        if (sub === WEEK) g.week = v; else if (sub === 'days') g.days = v; else set(g.keys, unesc(sub), v);
      } else if (sub === 'slotSeq' && s.length === 4) {
        g.parts = true;
        if (!g.seq) g.seq = {};
        set(g.seq, unesc(s[3]), v);
      } else if (sub === 'days' && s.length === 5) {
        const did = unesc(s[3]);
        if (s[4] === 'items') g.marks.set(did, v);
        else { if (!g.dayKeys.has(did)) g.dayKeys.set(did, {}); set(g.dayKeys.get(did), unesc(s[4]), v); }
      } else if (sub === 'days' && s.length === 6 && s[4] === 'items') {
        const did = unesc(s[3]);
        if (!g.items.has(did)) g.items.set(did, new Map());
        g.items.get(did).set(unesc(s[5]), v);
      }
    });
    progs.forEach((g, pid) => {
      const all = mapOf('programmes');
      if (!g.parts) { if (g.isWhole) set(all, pid, g.whole); return; }
      const prog = g.keys;
      if (g.seq) prog.slotSeq = g.seq;
      if (isObj(g.days) && own(g.days, 'raw')) prog.days = g.days.raw;
      else if (isObj(g.days) && Array.isArray(g.days.order)) prog.days = unique(g.days.order).map((did) => buildDay(g, did));
      set(all, pid, prog);
    });
    return out;
  }
  const unique = (list) => { const seen = new Set(); return list.filter((x) => typeof x === 'string' && x !== '__proto__' && !seen.has(x) && !!seen.add(x)); };
  function buildDay(g, did) {
    const day = { id: did }, keys = g.dayKeys.get(did), mark = g.marks.get(did);
    if (isObj(g.week) && own(g.week, did)) day.dow = g.week[did];
    if (keys) Object.keys(keys).forEach((k) => { day[k] = keys[k]; });
    if (isObj(mark) && own(mark, 'raw')) day.items = mark.raw;
    else if (isObj(mark) && Array.isArray(mark.order)) day.items = buildItems(mark.order, g.items.get(did) || new Map());
    return day;
  }
  /* The items of a day: the slots its order names, as far as they are there, in that order. An item the order does
     not name (the other device added it while this order was being written) goes where a newly added exercise goes:
     in front of the cool-down routine if the day ends with one, else at the end; several of them in slot order. */
  function buildItems(order, bySlot) {
    const out = unique(order).filter((slot) => bySlot.has(slot)).map((slot) => bySlot.get(slot));
    const named = new Set(order), extra = Array.from(bySlot.keys()).filter((slot) => !named.has(slot)).sort();
    if (!extra.length) return out;
    let at = out.length;
    for (let i = out.length - 1; i >= 0; i--) {
      const it = out[i];
      if (isObj(it) && 'routine' in it && (it.routine === 'cooldown' || it.block === 'cooldown')) { at = i; break; }
    }
    return out.slice(0, at).concat(extra.map((slot) => bySlot.get(slot)), out.slice(at));
  }
  // Is this path the order of a plan day's items?
  function isItemOrder(key, path) {
    const s = path.split('/');
    return key === 'plans' && s.length === 5 && s[0] === 'programmes' && s[2] === 'days' && s[4] === 'items';
  }
  // Does the order `after` merely follow from the order `before` and the items that are there now (vals: Map path ->
  // item)? Then nobody reordered the day: an item was added where new items go, or removed. Both orders as piece texts.
  function orderFollows(before, after, path, vals) {
    if (before === undefined) return false;
    const was = JSON.parse(before).order, is = JSON.parse(after).order, bySlot = new Map();
    if (!Array.isArray(was) || !Array.isArray(is)) return false;
    is.forEach((slot) => bySlot.set(slot, vals.get(path + '/' + esc(slot))));
    return same(buildItems(was, bySlot).map((it) => (isObj(it) ? it.slot : null)), is);
  }
  // Does a set of entries hold nothing but defaults: no piece with a time, and no whole copy ever taken over?
  function onlyDefaults(E, z) {
    let all = !(z > 0);
    E.forEach((e) => { if (e.t > 0) all = false; });
    return all;
  }
  /* Make target equal to source, in place. Nested objects and list entries that already hold the right content are
     kept as they are (the same object, the same order of keys); only what differs is replaced. */
  function applyInto(target, source) {
    Object.keys(target).forEach((k) => { if (!own(source, k)) delete target[k]; });
    Object.keys(source).forEach((k) => { if (k !== '__proto__') target[k] = blend(target[k], source[k]); });
    return target;
  }
  const idOf = (el) => (!isObj(el) ? null : typeof el.slot === 'string' ? 's:' + el.slot : typeof el.id === 'string' ? 'i:' + el.id : null);
  function blend(old, val) {
    if (old === undefined) return val;
    if (old === val || canon(old) === canon(val)) return old;
    if (isObj(old) && isObj(val)) return applyInto(old, val);
    if (!Array.isArray(old) || !Array.isArray(val)) return val;
    const byId = new Map();
    old.forEach((el) => { const id = idOf(el); if (id !== null && !byId.has(id)) byId.set(id, el); });
    return val.map((el) => {
      const id = idOf(el), prev = id === null ? undefined : byId.get(id);
      if (prev === undefined) return el;
      byId.delete(id);                              // each old entry is used once at most
      return blend(prev, el);
    });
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
  /* plans / settings: { json, u, z, E, vis }
       json  the committed object as text (what storage and GitHub get, before "_sync" is added)      u  its updatedAt
       E     Map path -> { t, h }: when each piece last changed and the hash of its value (NOTHING = removed)
       z     the floor: a piece that has no entry in E counts as "not there since z"
       vis   Map path -> canonical text of each piece, as the working copy was when it was last committed or merged */
  const osnap = { plans: null, settings: null };
  /* Copies this device remembers, to see what a device on the version before really changed (reading rule 2):
       legacy_<key>  the last copy WITHOUT "_sync" it took over: its own stored copy when this rule first ran, then every
                     such copy from GitHub or another tab; for settings that were never stored, the defaults
       seen_<key>    the last copy whose "_sync" no longer described it (an old device had fetched a copy of this
                     version and then saved)
     name -> { text, vis (Map path -> canonical text of each piece), base (the updatedAt its "_sync" was written at,
     -1 without "_sync") }. Stored as calilog_<name>; keptStored[name] is the text storage holds (null: none). */
  const kept = {}, keptStored = {};
  // The text of plans / settings in storage as this tab last wrote it or took it in: a save that finds exactly that
  // text there has nothing to merge from another tab, and does not read it again.
  const known = { plans: null, settings: null };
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
  // Give an object the documented keys of its kind: a missing one gets its default, one of the wrong type is replaced.
  function fixDefaults(key, obj) {
    const def = defaults(key);
    Object.keys(def).forEach((k) => {
      const d = def[k], v = obj[k];
      if (d === null) { if (v === undefined) obj[k] = null; return; }
      if (typeof v !== typeof d || (typeof d === 'object' && !isObj(v)) || (typeof d === 'number' && !isFinite(v))) obj[k] = d;
    });
    return obj;
  }
  function fillDefaults(key) {
    if (!isObj(data[key])) data[key] = {};
    return fixDefaults(key, data[key]);
  }
  // An object from outside as this store holds one: its top level copied, defaults filled in, without the bookkeeping.
  function tidy(key, value) {
    const obj = assign(defaults(key), value);
    delete obj[SYNC];
    fixDefaults(key, obj);
    obj.updatedAt = sane(obj.updatedAt);
    return obj;
  }
  // Remember the working copy as the committed content (its text, and the text of each piece).
  function snapContent(key) {
    const st = osnap[key];
    st.json = JSON.stringify(data[key]);
    st.vis = texts(flatten(key, data[key]));
  }
  // updatedAt of a committed object changes without its content changing (a merge, or just before a write).
  function setU(key, u) {
    const st = osnap[key], obj = JSON.parse(st.json);
    obj.updatedAt = u;
    st.u = u;
    st.json = JSON.stringify(obj);
    fillDefaults(key).updatedAt = u;
  }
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
  /* Same for plans / settings; returns true when the content changed. Only the pieces that differ from the committed
     state get a new time, so a save can never claim to be newer for anything it did not change (and a save that
     changed nothing claims nothing at all). A normal save dates a changed piece now, and later than the piece's last
     time. A { stamp: false } save dates it one millisecond after the value it replaces: it wins over that value and
     over nothing else (a piece that never had a real time keeps time 0, which loses to every real change). */
  function commitObject(key, doStamp) {
    const obj = fillDefaults(key), st = osnap[key], now = hooks.now();
    const refs = flatten(key, obj), flat = texts(refs);
    let changed = false, top = 0, worked = null;
    // Has a person ever changed anything in this object? (worked out once, when a { stamp: false } save needs it)
    const isWorked = () => { if (worked === null) worked = !onlyDefaults(st.E, st.z); return worked; };
    const touch = (path, json) => {
      const prev = st.E.get(path), base = prev ? prev.t : st.z;
      // { stamp: false }: right after the value it replaces; in an object nobody has changed yet it stays a default (0)
      let t = doStamp ? Math.max(now, base + 1) : (base > 0 ? base + 1 : (isWorked() ? 1 : 0));
      /* The order of a day's items that merely follows from which items are there (one was added where new items go,
         or one was removed) is not a change of the order: it keeps its time. So adding or removing an exercise can
         never undo a reordering made on another device, and two devices that each add or remove do not conflict. */
      if (json !== undefined && isItemOrder(key, path) && orderFollows(st.vis.get(path), json, path, refs)) t = base;
      if (json === undefined && t <= st.z) st.E.delete(path); else st.E.set(path, { t: t, h: json === undefined ? NOTHING : hashOf(json) });
      if (t > top) top = t;
      changed = true;
    };
    flat.forEach((json, path) => { if (st.vis.get(path) !== json) touch(path, json); });
    st.vis.forEach((json, path) => { if (!flat.has(path)) touch(path, undefined); });
    if (changed && doStamp) st.u = Math.max(stamp(st.u), top);
    obj.updatedAt = st.u;
    if (!changed) return false;
    st.vis = flat;
    st.json = JSON.stringify(obj);
    return true;
  }
  // A plans / settings object as it is written to storage and to GitHub: the committed content, then "_sync".
  function stored(key) {
    const st = osnap[key], out = JSON.parse(st.json), f = {};
    Array.from(st.E.keys()).sort().forEach((path) => {
      const e = st.E.get(path);
      if (e.h !== NOTHING || (e.t > st.z && !expired(true, e.t))) f[path] = e.t + ':' + e.h;
    });
    out[SYNC] = { v: FORMAT, u: st.u, z: st.z, f: f };     // u: the updatedAt this "_sync" describes (see readObject)
    return out;
  }
  function persist(key) {
    let text;
    if (isArr(key)) {
      const parts = [];
      snap[key].forEach((e) => { parts.push(e.json); });
      text = '[' + parts.join(',') + ']';
    } else {
      text = JSON.stringify(stored(key));
      // the remembered copies go to storage with it (the stored object no longer shows what they were from here on)
      ['legacy_' + key, 'seen_' + key].forEach((name) => {
        if (kept[name] && kept[name].text !== keptStored[name] && lsSet(name, kept[name].text)) keptStored[name] = kept[name].text;
      });
    }
    const ok = lsSet('data_' + key, text);
    if (ok) corrupt.delete(key);
    if (!isArr(key)) known[key] = ok ? text : null;
    return ok;
  }
  // Read-merge-write: another tab of the app may have stored records this tab has not heard about yet (the 'storage'
  // event arrives later). Fold what is stored under calilog_data_<key> (or the given text) into memory by the normal
  // merge rules, so writing this tab's state can never replace the other tab's records. True when memory changed.
  function mergeStored(key, touched, text) {
    const raw = text !== undefined ? text : lsGet('data_' + key);
    if (typeof raw !== 'string') return false;
    if (!isArr(key) && raw === known[key]) return false;     // exactly what this tab last wrote or took in: nothing new
    const value = parse(raw);
    if (isArr(key)) return Array.isArray(value) ? mergeRecords(key, value, touched) : false;
    if (!isObj(value)) return false;
    known[key] = raw;
    return mergeObject(key, value);
  }
  function savePending() { lsSet('pending', JSON.stringify(Array.from(pending))); }
  function saveMeta() { lsSet('meta', JSON.stringify(meta)); }
  function rewriteFailed(skip) {
    Array.from(failedWrites).forEach((name) => {
      if (name === skip) return;
      if (name.indexOf('data_') === 0 && ALL_KEYS.indexOf(name.slice(5)) >= 0) persist(name.slice(5));
      else if (kept[name]) { if (lsSet(name, kept[name].text)) keptStored[name] = kept[name].text; }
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
  // Does entry a win over entry b for the same piece? The later time; at the same time a value beats null and null
  // beats "removed"; then the larger hash, so that an exact tie ends the same way on every device.
  const rank = (h) => (h === NOTHING ? 0 : h === NULL_HASH ? 1 : 2);
  function beats(a, b) { return a.t !== b.t ? a.t > b.t : rank(a.h) !== rank(b.h) ? rank(a.h) > rank(b.h) : a.h > b.h; }
  function parseEntry(text) {       // "<time>:<hash>" as written by stored()
    const m = typeof text === 'string' ? /^(\d+(?:\.\d+)?):([0-9a-z]*)$/.exec(text) : null;
    return m ? { t: sane(Number(m[1])), h: m[2] } : null;
  }
  // Do the pieces that are there have exactly these values (Map path -> hash)?
  function sameHashes(st, hashes) {
    let n = 0, same = true;
    st.E.forEach((e, path) => { if (e.h !== NOTHING) { n++; if (hashes.get(path) !== e.h) same = false; } });
    return same && n === hashes.size;
  }
  function presentHashes(st) {
    const out = new Map();
    st.E.forEach((e, path) => { if (e.h !== NOTHING) out.set(path, e.h); });
    return out;
  }
  // The "_sync" of a stored object when it has one this version can read, and the updatedAt that "_sync" was written at.
  const syncOf = (value) => { const s = value[SYNC]; return isObj(s) && s.v === FORMAT && isObj(s.f) ? s : null; };
  const baseOf = (value) => { const s = syncOf(value); return s ? sane(s.u) : -1; };
  // Remember a copy (see "kept"). True when it differs from the one remembered so far.
  function keep(name, value, vis, base) {
    const was = kept[name];
    if (was && was.base === base && sameMap(was.vis, vis)) return false;
    kept[name] = { text: JSON.stringify(value), vis: vis, base: base };
    return true;
  }
  /* What a plans / settings object from outside says about each piece (the "Reading" rules in the header).
     -> { u, z, E (Map path -> { t, h }), vals (Map path -> value), text, hashes (Map path -> hash of each piece it has),
          base, old (written by a version that does not keep "_sync"), whole (it speaks for every piece: one it does not
          list is not there; false when it was read in part and says nothing about the rest) } */
  function readObject(key, value, useKept) {
    const obj = tidy(key, value), vals = flatten(key, obj), text = texts(vals), sync = syncOf(value), f = sync ? sync.f : null;
    const inc = { u: obj.updatedAt, z: sync ? sane(sync.z) : 0, E: new Map(), vals: vals, text: text, hashes: new Map(), base: baseOf(value), old: false, whole: true };
    const rec = (path) => (f && own(f, path) && path !== '__proto__' ? parseEntry(f[path]) : null);
    const gone = (fn) => { if (f) Object.keys(f).forEach((path) => { if (!inc.hashes.has(path)) { const r = rec(path); if (r) fn(path, r); } }); };
    text.forEach((json, path) => inc.hashes.set(path, hashOf(json)));
    // Rule 1. "_sync" describes the copy (it was written at this updatedAt, every value has its recorded hash, nothing
    // recorded is missing): a version that keeps "_sync" wrote it, and every recorded time holds.
    let described = !!f && inc.base === inc.u;
    if (described) inc.hashes.forEach((h, path) => { const r = rec(path); if (!r || r.h !== h) described = false; });
    if (described) gone((path, r) => { if (r.h !== NOTHING) described = false; });
    const recorded = () => {        // the times "_sync" records for values that are still as recorded, and its removals
      inc.hashes.forEach((h, path) => { const r = rec(path); if (r && r.h === h) inc.E.set(path, r); });
      gone((path, r) => { if (r.h === NOTHING) inc.E.set(path, r); });
    };
    if (described) { recorded(); return inc; }
    /* Otherwise a device on a version that does not keep "_sync" wrote it: the object is that device's whole state
       at its updatedAt. Which pieces did it change? */
    inc.old = true;
    const changed = (path, h) => { const r = rec(path); inc.E.set(path, { t: Math.max(r ? r.t : 0, inc.u), h: h }); };
    const memo = useKept ? kept[(f ? 'seen_' : 'legacy_') + key] : null;
    if (memo && memo.base === inc.base) {
      // Rule 2. This device remembers the last such copy of the same descent (both without "_sync", or both carrying
      // the same one): what differs from that copy was changed at this copy's updatedAt, a value put back included.
      // The rest it either still carries unchanged from the copy "_sync" describes, or this device took it in before.
      inc.whole = false;
      recorded();
      text.forEach((json, path) => {
        const before = memo.vis.get(path);
        if (before === json || (isItemOrder(key, path) && orderFollows(before, json, path, vals))) return;
        changed(path, inc.hashes.get(path));
      });
      memo.vis.forEach((json, path) => { if (!text.has(path)) inc.E.set(path, { t: inc.u, h: NOTHING }); });
    } else if (f) {
      // Rule 3. It carries a "_sync" (of a copy it had fetched before it saved): a value that no longer has its
      // recorded hash, is new or is gone was changed at this copy's updatedAt. An order of items that only gained or
      // lost items did not change: the items that came stand where a new item goes, and without them, and with the
      // ones that went put back (in whichever place; up to two of them), the order still has its recorded hash.
      const asRecorded = (order, path, hash) => {
        const is = (slots) => hashOf(canon({ order: slots })) === hash;
        const were = order.filter((slot) => { const e = rec(path + '/' + esc(slot)); return !!e && e.h !== NOTHING; });
        if (were.length !== order.length && !orderFollows(JSON.stringify({ order: were }), text.get(path), path, vals)) return false;
        const went = [];
        gone((p, e) => { if (e.h !== NOTHING && p.indexOf(path + '/') === 0) went.push(unesc(p.slice(path.length + 1))); });
        if (went.length > 2) return false;
        const put = (slots, slot) => slots.map((x, i) => slots.slice(0, i).concat([slot], slots.slice(i))).concat([slots.concat([slot])]);
        let tries = [were];
        went.forEach((slot) => { tries = tries.reduce((all, slots) => all.concat(put(slots, slot)), []); });
        return tries.some(is);
      };
      recorded();
      inc.hashes.forEach((h, path) => {
        if (inc.E.has(path)) return;
        const r = rec(path), order = r && isItemOrder(key, path) ? JSON.parse(text.get(path)).order : null;
        if (Array.isArray(order) && asRecorded(order, path, r.h)) { inc.E.set(path, r); return; }
        changed(path, h);
      });
      gone((path, r) => { if (r.h !== NOTHING) inc.E.set(path, { t: Math.max(r.t, inc.u), h: NOTHING }); });
    } else {
      // Rule 4. No "_sync" and nothing to compare with: the object as a whole is what was true at its updatedAt.
      inc.hashes.forEach((h, path) => inc.E.set(path, { t: inc.u, h: h }));
      inc.z = inc.u;
    }
    return inc;
  }
  // Put pieces taken from another copy into the working copy (in place). True when what the app sees changed.
  function rebuild(key, take) {
    const st = osnap[key], vals = new Map(), before = st.vis;
    st.vis.forEach((json, path) => vals.set(path, JSON.parse(json)));
    take.forEach((v, path) => { if (v === undefined) vals.delete(path); else vals.set(path, v); });
    // (starting from the defaults keeps every documented key where it is, also one whose last entry just went)
    applyInto(fillDefaults(key), assign(assign(defaults(key), { updatedAt: st.u }), build(key, vals)));
    fillDefaults(key);
    snapContent(key);
    // E follows what the object now holds: a piece that is no longer part of it (a day that left the list of days) is
    // forgotten, and a piece whose value was worked out here (an order with a newly placed item) keeps its time
    st.E.forEach((e, path) => { if (e.h !== NOTHING && !st.vis.has(path)) st.E.delete(path); });
    st.vis.forEach((json, path) => {
      const e = st.E.get(path), h = hashOf(json);
      if (!e || e.h !== h) st.E.set(path, { t: e ? e.t : st.z, h: h });
    });
    return !sameMap(before, st.vis);
  }
  /* Merge what another copy says into the committed state, piece by piece: for each piece the later change wins.
     Returns inc with inc.changed = true when the content (what the app sees) changed. */
  function joinObject(key, inc) {
    const st = osnap[key], take = new Map();
    let took = false, noted = false, gaveWay = false;
    inc.changed = false;
    if (key === 'plans' && (inc.whole || inc.backup)) {
      /* Library defaults are not edits. A plan that holds nothing but defaults (a new device, a browser that lost its
         storage) is never merged into another one; and when a whole copy that somebody has worked with comes in, such
         a plan gives way to it as a whole. So a new device cannot bring back an exercise that was removed, nor put
         the defaults of its own library into a plan the owner already has. */
      if (onlyDefaults(inc.E, inc.z)) { if (inc.keep) persist(key); return inc; }
      if (inc.whole && onlyDefaults(st.E, st.z)) {
        st.vis.forEach((json, path) => { if (!inc.hashes.has(path)) take.set(path, undefined); });
        st.E = new Map();
        gaveWay = took = true;
      }
    }
    const paths = new Set(st.E.keys());
    inc.E.forEach((e, path) => paths.add(path));
    paths.forEach((path) => {
      const have = st.E.get(path), given = inc.E.get(path);
      if (!given && !inc.whole) return;             // a copy that was read in part says nothing about the rest
      const mine = have || { t: st.z, h: NOTHING }, theirs = given || { t: inc.z, h: NOTHING };
      if (key === 'plans' && !gaveWay) {
        // the same for a single default (time 0): it is not added to a plan that does not have it, and it goes when
        // a whole copy does not have it
        if (!have && theirs.t === 0 && theirs.h !== NOTHING) return;
        if (!given && mine.t === 0 && mine.h !== NOTHING) { take.set(path, undefined); st.E.delete(path); took = true; return; }
      }
      if (!beats(theirs, mine)) return;
      if (theirs.h !== mine.h) take.set(path, theirs.h === NOTHING ? undefined : inc.vals.get(path));
      st.E.set(path, { t: theirs.t, h: theirs.h });
      took = true;
    });
    if (inc.whole && inc.z > st.z) { st.z = inc.z; noted = true; }
    inc.changed = take.size > 0 && rebuild(key, take);
    st.E.forEach((e, path) => { if (e.h === NOTHING && (e.t <= st.z || expired(true, e.t))) st.E.delete(path); });
    /* updatedAt: never below the copy that was merged (a backup that brought nothing does not count). When this
       device took something from that copy and still holds more than it has, updatedAt goes ONE above it: a version
       that only compares updatedAt then takes the merged object in place of the copy it merged. One, not "now": a
       merge is not an edit, and a device on such a version that has saved something of its own since (its updatedAt
       is its clock) keeps looking newer, so it sends its change instead of dropping it. */
    let u = took || !inc.backup ? Math.max(st.u, inc.u) : st.u;
    if (took && u <= inc.u && !sameHashes(st, inc.hashes)) u = inc.u + 1;
    if (u !== st.u) { setU(key, u); noted = true; }
    if (!inc.changed && (took || noted || inc.keep)) persist(key);   // bookkeeping only: stored, not announced
    return inc;
  }
  // Merge a plans / settings object from GitHub, another tab or (fromBackup) a backup. -> inc, see joinObject.
  function takeObject(key, incoming, fromBackup) {
    const inc = readObject(key, incoming, !fromBackup), st = osnap[key];
    // A device whose plan is nothing but defaults has nothing of its own to keep: the plan in a backup is then taken
    // as a whole, exactly like a copy from GitHub (joinObject lets the defaults give way to it).
    const asWhole = fromBackup && key === 'plans' && onlyDefaults(st.E, st.z) && !onlyDefaults(inc.E, inc.z);
    if (fromBackup && !asWhole) {
      // "Merge" keeps everything on this device: a backup only brings values. What it does not have stays (it speaks
      // for no other piece and sets no floor), and a piece that already has the backup's value keeps the time it has here.
      inc.backup = true;
      inc.whole = false;
      inc.z = 0;
      if (key !== 'plans' || !onlyDefaults(inc.E, 0)) inc.E.forEach((e, path) => { const mine = st.E.get(path); if (mine ? mine.h === e.h : e.h === NOTHING) inc.E.delete(path); });
    } else if (inc.old) {
      // a copy from a version that does not keep "_sync" is remembered, to tell what the next one changed (rule 2)
      inc.keep = keep((inc.base < 0 ? 'legacy_' : 'seen_') + key, incoming, inc.text, inc.base);
    }
    return joinObject(key, inc);
  }
  function mergeObject(key, incoming, fromBackup) { return takeObject(key, incoming, fromBackup).changed; }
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
  // Import with mode 'replace': the file's object becomes the truth as a whole, dated so that it also wins on the
  // user's other devices (every piece gets that time, and whatever the file does not have counts as removed then).
  function replaceObject(key, incoming) {
    const obj = tidy(key, incoming), st = osnap[key];
    if (sameMap(texts(flatten(key, obj)), st.vis)) return false;
    const at = obj.updatedAt > st.u ? obj.updatedAt : stamp(st.u);
    obj.updatedAt = at;
    applyInto(fillDefaults(key), obj);
    fillDefaults(key);
    snapContent(key);
    st.u = at;
    st.z = at;
    st.E = new Map();
    st.vis.forEach((json, path) => st.E.set(path, { t: at, h: hashOf(json) }));
    return true;
  }

  // Until init() has loaded what is stored, plans and settings are the defaults (so a save before init() cannot throw).
  ['plans', 'settings'].forEach((key) => {
    osnap[key] = { json: '', u: 0, z: 0, E: readObject(key, {}, false).E, vis: null };
    snapContent(key);
  });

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
      overwrite(data[key], tidy(key, value || {}));
      ['legacy_' + key, 'seen_' + key].forEach((name) => {      // the copies remembered for reading rule 2
        const text = lsGet(name), was = typeof text === 'string' ? parse(text) : null;
        keptStored[name] = typeof text === 'string' ? text : null;
        kept[name] = isObj(was) ? { text: text, vis: texts(flatten(key, tidy(key, was))), base: baseOf(was) } : null;
      });
      // A stored copy with a "_sync" that describes it carries the time of each piece. One stored by the version before
      // is taken over as it is: every piece gets the time the object was last saved (reading rule 4).
      const inc = readObject(key, value || {}, false);
      if (value && inc.old) {
        keep((inc.base < 0 ? 'legacy_' : 'seen_') + key, value, inc.text, inc.base);     // written to storage with the next save
        /* If a change made on the version before was still waiting to be sent, the copy is "what this device had when
           it was last in touch with GitHub, plus that change". Its pieces are then dated at that last contact, not at
           the change: whatever another device changed since wins, piece by piece, instead of being undone by this
           device's whole copy; the unsent change itself still wins wherever nobody else touched the same piece. */
        const last = num(meta.lastSyncAt);
        if (inc.base < 0 && pending.has(key + '.json') && last > 0 && last + 1 < inc.u) {
          inc.E.forEach((e) => { e.t = last + 1; });
          inc.z = last + 1;
        }
      }
      // Settings nobody ever stored are the defaults, on every device: an old device's first copy is compared with them.
      if (!value && key === 'settings' && !kept.legacy_settings) keep('legacy_settings', defaults(key), texts(flatten(key, tidy(key, {}))), -1);
      osnap[key] = { json: '', u: data[key].updatedAt, z: inc.z, E: inc.E, vis: null };
      snapContent(key);
      known[key] = value ? raw : null;
    }
  }
  function loadConfig() {
    const c = parse(lsGet('gh') || 'null');
    gh = isObj(c) && str(c.token) && str(c.owner) && str(c.repo)
      ? { token: str(c.token), owner: str(c.owner), repo: str(c.repo), branch: str(c.branch) || 'main' } : null;
  }
  function loadAll() {
    corrupt.clear();
    pending.clear();
    dirty.clear();
    const p = parse(lsGet('pending') || '[]');
    if (Array.isArray(p)) p.forEach((f) => { if (typeof f === 'string' && keyOfFile(f)) markPending(f); });
    const m = parse(lsGet('meta') || 'null');
    meta = { lastSyncAt: isObj(m) && num(m.lastSyncAt) ? m.lastSyncAt : null, authExpired: isObj(m) && m.authExpired === true };
    ALL_KEYS.forEach(loadKey);      // (after the two above: taking a stored copy over looks at what was still unsent)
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
      data: { sessions: clone(sessions()), custom: clone(custom()), plans: withSync('plans'), settings: withSync('settings') }
    };
  }
  // plans / settings as a backup holds them: the object, and "_sync" so that the backup can later be merged in piece by piece
  function withSync(key) {
    const out = clone(fillDefaults(key));
    out[SYNC] = stored(key)[SYNC];
    return out;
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
          changed = replace ? replaceObject(key, src[key]) : mergeObject(key, src[key], true);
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
      const inc = takeObject(key, value, false);
      index = { u: inc.u, h: inc.hashes };          // what GitHub's copy holds: its updatedAt and the hash of each piece
      changed = inc.changed;
    } else index = null;                            // an empty file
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
    // plans / settings: by the VALUE of each piece, never by a time. Two copies that hold the same values are in step
    // whatever their bookkeeping says, so taking stored data over, or reading a copy an older version wrote, sends nothing.
    // A plan that holds nothing but defaults is never written over a plan that is already there (see joinObject).
    if (!isArr(key) && rem.sha && rem.index && key === 'plans' && onlyDefaults(osnap[key].E, osnap[key].z)) return false;
    if (!isArr(key)) return rem.sha ? !rem.index || !sameHashes(osnap[key], rem.index.h) : (osnap[key].u > 0 || pending.has(file));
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
    if (!isArr(key)) return { text: JSON.stringify(stored(key), null, 1), index: { u: osnap[key].u, h: presentHashes(osnap[key]) } };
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
      const rem = remote.get(file);
      // A version that only compares updatedAt must see every new copy of plans / settings as newer than the one it replaces.
      if (!isArr(key) && rem.sha && rem.index && osnap[key].u <= rem.index.u) { setU(key, rem.index.u + 1); persist(key); }
      const seq = dirty.get(file), body = fileBody(file);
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
