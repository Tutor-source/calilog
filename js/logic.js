/*
 * js/logic.js  ->  window.CaliLogic
 * The pure training logic of CaliLog: editing the user's programmes, building and measuring sessions, history and
 * personal bests, the user's progression rules, the week / month calendar and consistency counts.
 * Pure functions over CaliLib data and plain objects. NO DOM, NO storage, NO hidden clock: anything that needs
 * "today" or "now" takes it as an argument. Returns data and plain-English strings only (never HTML).
 * Classic script, one IIFE, one global. Needs js/library.js (window.CaliLib) loaded first.
 *
 * Test:  node tools/test-logic.js     (loads library.js then logic.js through vm)
 *
 * CONVENTIONS
 *  - Dates are local 'YYYY-MM-DD' strings. All date maths uses UTC arithmetic on the parts, so DST can never slip a day.
 *  - Weeks start on Monday.
 *  - Never mutates CaliLib. Programmes handed to the user are deep copies. Functions that edit a plans / session
 *    object edit it IN PLACE (the caller saves afterwards); they do not touch updatedAt, the caller stamps it.
 *  - Defensive: sessions that are not arrays / objects, tombstones (deleted:true), items without a target, sets with
 *    null values and exercise ids that no longer exist never throw. Tombstones are skipped by every function.
 *  - A "counted session" (used by weekOf, month, consistency) is a live session that is not isEmpty(). Opening a day
 *    and logging nothing therefore never counts as training.
 *  - A "done set" in history / bests / advice is { done: true } with a finite value > 0.
 *    (moveUpAdvice is stricter: see there.)
 *  - Custom exercises are not in CaliLib. Functions that take an exercise id accept an optional extra
 *    `exercise` object ({ id, name, unit, perSide, category? }) so the caller can pass a custom exercise; without it
 *    an unknown id just gets no default dosage.
 *
 * PUBLIC API  (exercise ids and slots are strings; "plans" is the Plans object from CaliStore)
 *
 * Plans
 *  ensurePlans(plans) -> boolean
 *      Fills in every CaliLib programme missing from plans.programmes (deep copy), sets plans.active to 'home' when it
 *      is not a valid programme id, sets plans.libVersion = CaliLib.VERSION. Never overwrites a programme the user has
 *      (an entry that is not a programme object with a days array counts as missing). true = something changed, save.
 *  programme(plans, id?) -> Programme | null        the user's copy; the active one when id is omitted
 *  dayFor(plans, dateStr, programmeId?) -> { programme, day } | null
 *      weekly: the day whose dow matches the date. flex: its single session day. Active programme unless given.
 *  firstDay(plans, programmeId?) -> 0..6 | null     the weekday (0 = Sunday) of a weekly programme's first day (days[0]);
 *      null for a flex programme or one without days.
 *  setFirstDay(plans, programmeId, dow) -> boolean  moves the whole week of a weekly programme so that its first day
 *      falls on weekday dow; every day keeps its distance to the first one. true = something changed, save plans.
 *      Anything else (flex programme, unknown id, dow not a whole number 0..6, already there) changes nothing: false.
 *      A move also replaces the two notes of an older stored plan that name a weekday ("Shorter than Monday.") with
 *      the wording the library has now, wherever a note still reads exactly as the library wrote it.
 *  findItem(plans, slot) -> { programme, day, item, index } | null      searches both programmes (slots are unique)
 *  swapExercise(plans, slot, newExerciseId, { allMatching?: false, exercise? }) -> [slot, ...]
 *      Replaces the exercise in that slot (and with allMatching in every slot of the SAME programme that currently has
 *      the same exerciseId; routine items are never touched). New range, unit and perSide come from the new exercise's
 *      default dosage; sets, rest, restSec, rir, block and optional/light stay; note = the new exercise's first cue;
 *      altExerciseId cleared. Returns the slots changed ([] for an unknown slot or exercise, a routine item, or when
 *      the exercise is already the one in the slot).
 *  addItem(plans, programmeId, dayId, exerciseId, { block?, sets?, range?, exercise?, tag? }) -> Item | null
 *      Inserts before the cool-down routine item (or at the end). The new slot is '<dayId>-x<n>' where n is one more than
 *      the largest such number on that day or ever handed out for that day, and the slot is not used anywhere
 *      (deterministic, no randomness / clock). The programme keeps the counter as programme.slotSeq = { [dayId]: n },
 *      so a removed added slot is never given again (resetProgramme keeps the counter).
 *      tag: a short string put behind the number, '<dayId>-x<n>-<tag>' (cleaned to lower-case letters and digits,
 *      eight at most). The app passes slotTag(exerciseId). Two devices that each add an exercise to the same day
 *      before they sync count the same n; the tag keeps the slots of two DIFFERENT exercises apart, so the sync
 *      (which merges plan items by slot) keeps both, and gives the SAME exercise the same slot on both, so it is in
 *      the day once and not twice. Without a tag the slot is '<dayId>-x<n>' as before. A slot is an opaque name
 *      everywhere else: nothing reads the number or the tag out of it again but the counting here.
 *  slotTag(exerciseId) -> string     six lower-case letters and digits worked out from the id alone (FNV-1a, 32 bit,
 *      base 36): the same on every device, different for different exercises. Do not change how it is worked out: two
 *      app versions on two devices would then name the same added exercise differently, and it would show twice.
 *      block defaults from the category (skill -> 'skill', core -> 'core', mobility -> 'mobility', else 'strength').
 *      sets = a number or [min,max] (default the exercise's dosage); range = [min,max] (default the dosage); rest /
 *      restSec / rir come from the dosage (null for drills). null when the programme, day or exercise is unknown.
 *  removeItem(plans, slot) -> boolean
 *  updateItem(plans, slot, patch) -> Item | null     shallow merge of patch (arrays/objects copied); slot cannot change
 *  moveItem(plans, slot, delta) -> boolean           moves within its day; false when it would leave the list or delta is 0
 *  restoreSwap(plans, before, slots, exerciseId?) -> [slot, ...]  Undo of swapExercise. before = a copy of plans taken
 *      before the swap, slots = what swapExercise returned, exerciseId = the exercise the swap put in. Puts back, in
 *      each of those slots that still exists (in plans and in before) and still holds that exercise, exactly the
 *      fields a swap sets (exerciseId, range, unit, perSide, note, altExerciseId) and nothing else: sets, rest and
 *      every other item stay as they are NOW, and a slot that was swapped again in between is left alone. Returns
 *      the slots it put back. (Without exerciseId every listed slot that still exists is put back.)
 *  restoreItem(plans, before, slot) -> boolean       Undo of removeItem. Puts the item that had this slot in before
 *      back into the same day of plans as that day is now: behind the nearest of its earlier neighbours that is still
 *      there, else in front of the nearest later one, else where a new exercise goes. false (and no change) when the
 *      slot is in plans already, was not in before, or its day is gone.
 *      Why these two and not "copy before back": a change from the user's other device can arrive between an action
 *      and its Undo; putting the whole earlier plan back would undo that change too, on both devices.
 *  resetProgramme(plans, programmeId) -> Programme | null     back to the CaliLib default (deep copy, keeping slotSeq
 *      and the weekday the week starts on, see setFirstDay); null if unknown id
 *
 * Sessions
 *  resolveDay(day) -> [ entry ]
 *      exercise item -> { type: 'work'|'drill', item, exercise (Exercise|undefined), alt (Exercise|null) }
 *                       drill when the exercise is a drill or the item unit is 'min'
 *      routine item  -> { type: 'routine', item, routine (Routine|undefined),
 *                         drills: [ { exercise, dose, sets, note, key } ] }   key = item.slot + ':' + exerciseId
 *  newSession({ id, date, programme, day, now }) -> Session
 *      One item per 'work' entry: slot, exerciseId, target copied from the programme item (sets, range, unit,
 *      restSec, rir, perSide), sets = max(1, target.sets[0]) empty rows { value:null, rir:null, done:false } (the
 *      prescribed minimum; the screen offers an "add set" control for more), pain false, note '', skipped false.
 *      blankSession / addExercise items start with ONE empty row. startedAt = now, finishedAt = null, updatedAt = now, checks {}.
 *  blankSession({ id, date, now }) -> Session        programmeId null, dayId null, title 'Extra session'
 *  addExercise(session, exerciseId, exercise?) -> item     appends an item (slot null) with the default dosage as target
 *  sessionFor(sessions, dateStr, dayId) -> Session | null  latest updatedAt among live sessions on that date with that dayId
 *  syncSession(session, day) -> boolean     brings an UNFINISHED session that follows a plan day (session.dayId === day.id)
 *      in step with that day after the plan was edited; true when it changed the session (the caller saves). In place.
 *      (a) every 'work' entry of resolveDay(day) whose slot is not among session.items gets an item (target copied from
 *          the plan item, one empty row per prescribed set like newSession), inserted where the plan's order puts it:
 *          right after the closest earlier plan item present, else before the closest later one, else first;
 *      (b) an item whose slot is no longer a work slot of the day is removed when it has no done sets, no note and no
 *          pain flag; (c) an item whose slot still exists but whose plan exerciseId changed, and which has no done sets,
 *          takes the plan's exerciseId and target and gets the plan's number of empty rows.
 *      Never touched: items with done sets, extra items (slot null), finished sessions (finishedAt set), sessions of
 *      another day, drill and routine entries. updatedAt is left to the caller / store.
 *  sessionStats(session, day?) -> { setsDone, setsLogged, setsPlanned, itemsDone, itemsTotal, checksDone, checksTotal,
 *                                   pct (0..1), durationMin | null }
 *      Skipped items are left out of every count. Per item, planned = target.sets[0] (the prescribed minimum; with no
 *      target, the number of rows, at least 1). setsDone = done sets counted up to planned per item (so setsDone <=
 *      setsPlanned); setsLogged = every done set. An item is done when its counted sets reach planned.
 *      checksTotal is 0 without `day`; with it, each drill item and each whole routine is one check. A routine is ticked
 *      by checks[slot] or by every one of its drills being ticked. Without `day`, checksDone = number of ticked keys.
 *      pct = (setsDone + checksDone) / (setsPlanned + checksTotal), 0 when that is 0.
 *      durationMin = whole minutes between startedAt and finishedAt, null unless both exist and finishedAt >= startedAt.
 *  isEmpty(session) -> boolean     no done sets, no ticked checks and no notes (session note or any item note)
 *
 * History
 *  history(sessions, exerciseId) -> [ { date, sessionId, sets: [ { value, rir } ], best, total, avgRir|null, pain, note } ]
 *      newest first (date, then updatedAt); only sessions with a done set of that exercise. If a session holds the
 *      exercise twice the sets are joined. avgRir is rounded to one decimal; note joins item notes with ' / '.
 *  lastTime(sessions, exerciseId, beforeDate) -> entry | null    newest history entry strictly before beforeDate
 *  best(sessions, exerciseId) -> { value, date, sessionId } | null   best single done set (a tie keeps the earliest)
 *  bests(sessions) -> { [exerciseId]: { value, date, sessionId } }
 *  goalFor(settings, exerciseId) -> number | null     settings.goals override (a number > 0), else the library goal
 *  goalProgress(sessions, settings, exerciseId) -> { goal, best (number|null), pct (0..1), reached }
 *
 * Progression (the user's own rules, RULES.moveUpWhen and RULES.goldenRule)
 *  moveUpAdvice(item) -> { ready, nextId, title, text }
 *      ready when the item has no pain flag, has a target, has at least target.sets[0] done sets, and EVERY done set has a
 *      value >= target.range[1] (a done set with no value is not good enough). nextId = the exercise's "next" or null
 *      (then the text suggests adding a set or slowing down). title / text are shown to the user as they are.
 *  backOffAdvice(item) -> { suggest, prevId, title, text }     suggest when item.pain is true; prevId = exercise "prev" or null
 *  effortNote(item) -> string | null     a gentle note about RIR 0 on a skill or hold, or every set far easier than planned
 *  placement(path, answers) -> stepIndex     answers = booleans in question order; stops at the first one that is not true
 *  pathStatus(path, sessions, settings) -> { level (settings.pathLevels[path.id] | null),
 *                                            steps: [ { exerciseId, best, goal, reached, current } ] }
 *      current = the first step at or after the level (0 when none is set) that has not reached its goal; when every
 *      step has, the last step. Exactly one step is current.
 *
 * Calendar and consistency
 *  weekOf(sessions, plans, dateStr, { since? }) -> { start, days: [7 x { date, dow, isToday, planned: {title,type}|null,
 *                                                    sessionIds, status }], done, planned }
 *      dateStr is "today". start = that week's Monday. Days run Monday to Sunday. sessionIds = counted sessions that day.
 *      status: 'done'    a session finished, or an unfinished one at >= 80% (pct) of the plan day it follows (its own
 *                        dayId, whichever weekday that day falls on now), or any counted session on a day with no
 *                        planned training
 *              'partial' a counted session that is neither (an unfinished one under 80%, or a free session on a planned day)
 *              'planned' a planned training day that is today or later with nothing logged
 *              'missed'  a planned training day before today with nothing logged
 *              'rest'    a rest day with nothing logged
 *              'none'    no plan for the day (flex programme) and nothing logged, or a day before opts.since
 *      Weekly programme: planned = the day's {title, type} ('rest' days included); the return's planned = number of
 *      non-rest days, done = days with status 'done'. Flex programme: every day's planned is null, return planned =
 *      perWeek[0] (or 0), done = days with status 'done'. opts.since ('YYYY-MM-DD', for example settings.startedOn)
 *      keeps days before it from showing 'missed' (they are 'none' unless something was logged).
 *  month(sessions, year, month0) -> [ week ]   week = 7 x { date, inMonth, count }, Monday first, whole weeks only
 *  consistency(sessions, dateStr) -> { thisWeek, last7, last28, weeksInARow, total }
 *      counted sessions: this Monday-Sunday week; the 7 and 28 days up to and including dateStr; all. weeksInARow =
 *      consecutive weeks with >= 2 counted sessions, counting back from this week, or from last week when this week
 *      does not have 2 yet (a week in progress never breaks the run).
 *  weekNumber(settings, dateStr) -> number >= 1 | null     1 on startedOn and the 6 days after; null when unset or in the future
 *
 * Date helpers (also public, they are handy for the screens): addDays(dateStr, n) -> dateStr,
 *  dowOf(dateStr) -> 0..6 (0 Sunday), mondayOf(dateStr) -> dateStr, daysBetween(a, b) -> whole days b - a.
 */
(function (root) {
  'use strict';

  var Lib = root.CaliLib;

  /* ------------------------------------------------------------------ small helpers ---- */

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function text(v) { return typeof v === 'string' ? v.trim() : ''; }
  function mid(r) { return Math.round((r[0] + r[1]) / 2); }
  function pair(v, fallback) {
    return Array.isArray(v) && isNum(v[0]) && isNum(v[1]) ? [v[0], v[1]] : fallback;
  }
  // The plan's pain rule, quoted verbatim from the library (fallback if the library lacks it).
  var RULE_PAIN = (Lib && Lib.RULES && typeof Lib.RULES.goldenRule === 'string' && Lib.RULES.goldenRule.trim()) ||
    'Sharp wrist or elbow pain, or pain still there the next day, means cut back.';
  function unitWord(unit, n) {
    if (unit === 'sec') return n === 1 ? 'second' : 'seconds';
    return n === 1 ? 'rep' : 'reps';
  }
  function exOf(id) { return typeof id === 'string' && Lib ? Lib.exercise(id) : undefined; }

  /* ------------------------------------------------------------------ dates ---- */

  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }

  function dayNum(str) {                         // whole days since 1970-01-01, or null for a bad date
    if (typeof str !== 'string') return null;
    var m = DATE_RE.exec(str);
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    var t = Date.UTC(y, mo - 1, d);
    var back = new Date(t);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
    return Math.round(t / 86400000);
  }
  function fromDayNum(n) {
    var d = new Date(n * 86400000);
    return pad(d.getUTCFullYear(), 4) + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2);
  }
  function addDays(str, n) {
    var d = dayNum(str);
    return d === null ? null : fromDayNum(d + n);
  }
  function dowOf(str) {
    var d = dayNum(str);
    if (d === null) return null;
    return new Date(d * 86400000).getUTCDay();
  }
  function mondayOf(str) {
    var d = dayNum(str);
    if (d === null) return null;
    var dow = new Date(d * 86400000).getUTCDay();
    return fromDayNum(d - ((dow + 6) % 7));
  }
  function daysBetween(a, b) {
    var x = dayNum(a), y = dayNum(b);
    return x === null || y === null ? null : y - x;
  }

  /* ------------------------------------------------------------------ plans ---- */

  function libProgrammeIds() { return Lib.PROGRAMMES.map(function (p) { return p.id; }); }

  function ensurePlans(plans) {
    if (!isObj(plans)) return false;
    var changed = false;
    if (!isObj(plans.programmes)) { plans.programmes = {}; changed = true; }
    Lib.PROGRAMMES.forEach(function (p) {
      var mine = plans.programmes[p.id];
      if (!isObj(mine) || !Array.isArray(mine.days)) {
        plans.programmes[p.id] = clone(p);
        changed = true;
      }
    });
    if (libProgrammeIds().indexOf(plans.active) < 0) { plans.active = 'home'; changed = true; }
    if (plans.libVersion !== Lib.VERSION) { plans.libVersion = Lib.VERSION; changed = true; }
    return changed;
  }

  function programme(plans, id) {
    if (!isObj(plans) || !isObj(plans.programmes)) return null;
    var p = plans.programmes[id || plans.active];
    return isObj(p) ? p : null;
  }

  function dayFor(plans, dateStr, programmeId) {
    var p = programme(plans, programmeId);
    if (!p) return null;
    var days = arr(p.days);
    if (p.schedule === 'flex') return days.length ? { programme: p, day: days[0] } : null;
    var dow = dowOf(dateStr);
    if (dow === null) return null;
    for (var i = 0; i < days.length; i++) {
      if (days[i] && days[i].dow === dow) return { programme: p, day: days[i] };
    }
    return null;
  }

  function isDow(v) { return isNum(v) && v === Math.floor(v) && v >= 0 && v <= 6; }
  function firstDay(plans, programmeId) {
    var p = programme(plans, programmeId);
    if (!p || p.schedule !== 'weekly') return null;
    var days = arr(p.days);
    return days.length && isObj(days[0]) && isDow(days[0].dow) ? days[0].dow : null;
  }
  /* Two notes of the home week used to name a weekday. That is only true while the week starts on Monday, so a move
     replaces them with what the library says now. Nothing else in a plan the user already has is ever reworded. */
  var WEEKDAY_NOTES = [
    ['Shorter than Monday. Quality only.', 'Shorter than in Skill A. Quality only.'],
    ['Try for 1 more rep than Tuesday.', 'Try for 1 more rep than on your pull + legs day.']
  ];
  function setFirstDay(plans, programmeId, dow) {
    var from = firstDay(plans, programmeId);
    if (from === null || !isDow(dow) || dow === from) return false;
    var shift = (dow - from + 7) % 7;
    arr(programme(plans, programmeId).days).forEach(function (d) {
      if (!isObj(d)) return;
      if (isDow(d.dow)) d.dow = (d.dow + shift) % 7;
      arr(d.items).forEach(function (it) {
        if (!isObj(it)) return;
        WEEKDAY_NOTES.forEach(function (n) { if (it.note === n[0]) it.note = n[1]; });
      });
    });
    return true;
  }
  /* The plan day with this id, in whichever programme it is (day ids are unique across programmes). */
  function dayById(plans, id) {
    var progs = allProgrammes(plans);
    for (var a = 0; a < progs.length; a++) {
      var days = arr(progs[a].days);
      for (var b = 0; b < days.length; b++) {
        if (isObj(days[b]) && days[b].id === id) return days[b];
      }
    }
    return null;
  }

  function allProgrammes(plans) {
    var out = [];
    if (!isObj(plans) || !isObj(plans.programmes)) return out;
    Object.keys(plans.programmes).forEach(function (k) {
      if (isObj(plans.programmes[k])) out.push(plans.programmes[k]);
    });
    return out;
  }

  function findItem(plans, slot) {
    if (typeof slot !== 'string') return null;
    var progs = allProgrammes(plans);
    for (var a = 0; a < progs.length; a++) {
      var days = arr(progs[a].days);
      for (var b = 0; b < days.length; b++) {
        var items = arr(days[b] && days[b].items);
        for (var c = 0; c < items.length; c++) {
          if (items[c] && items[c].slot === slot) {
            return { programme: progs[a], day: days[b], item: items[c], index: c };
          }
        }
      }
    }
    return null;
  }

  function isRoutineItem(item) { return !!item && typeof item === 'object' && 'routine' in item; }

  /* The exercise (library, or the caller's custom one) used to make default dosages. */
  function lookupExercise(id, given) {
    var ex = exOf(id);
    if (ex) return ex;
    if (isObj(given) && given.id === id) return given;
    return null;
  }

  function restBits(ex) {
    var d = ex && ex.dosage;
    var r = d && pair(d.restSec, null);
    if (!r || (r[0] === 0 && r[1] === 0)) return { rest: null, restSec: null };
    var label = r[0] === r[1] ? r[0] + 's' : r[0] + '\u2013' + r[1] + 's';
    return { rest: label, restSec: mid(r) };
  }

  function defaultRange(ex) { return ex.unit === 'sec' ? [20, 30] : [8, 12]; }
  function defaultSets() { return [3, 3]; }

  function swapExercise(plans, slot, newExerciseId, opts) {
    opts = opts || {};
    var found = findItem(plans, slot);
    var ex = lookupExercise(newExerciseId, opts.exercise);
    if (!found || !ex || isRoutineItem(found.item)) return [];
    var oldId = found.item.exerciseId;
    if (oldId === newExerciseId) return [];
    var targets = [found.item];
    if (opts.allMatching) {
      targets = arr(found.programme.days).reduce(function (acc, d) {
        arr(d && d.items).forEach(function (it) {
          if (it && !isRoutineItem(it) && it.exerciseId === oldId) acc.push(it);
        });
        return acc;
      }, []);
    }
    var changed = [];
    targets.forEach(function (it) {
      var d = ex.dosage;
      it.exerciseId = ex.id;
      it.range = d ? clone(pair(d.range, defaultRange(ex))) : defaultRange(ex);
      it.unit = ex.unit === 'sec' ? 'sec' : 'reps';
      it.perSide = ex.perSide === true;
      it.note = arr(ex.cues).length ? ex.cues[0] : '';
      it.altExerciseId = null;
      changed.push(it.slot);
    });
    return changed;
  }

  function dayOf(plans, programmeId, dayId) {
    var p = programme(plans, programmeId);
    if (!p) return null;
    var days = arr(p.days);
    for (var i = 0; i < days.length; i++) if (days[i] && days[i].id === dayId) return days[i];
    return null;
  }

  function allSlots(plans) {
    var set = {};
    allProgrammes(plans).forEach(function (p) {
      arr(p.days).forEach(function (d) {
        arr(d && d.items).forEach(function (it) { if (it && typeof it.slot === 'string') set[it.slot] = true; });
      });
    });
    return set;
  }

  // The tag of an exercise for addItem's opts.tag: six characters worked out from its id (FNV-1a, 32 bit, in base 36),
  // so it is the same on every device and in every later version, and different for different exercises.
  function slotTag(exerciseId) {
    var s = exerciseId == null ? '' : String(exerciseId), h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    var t = ((h >>> 0) % 2176782336).toString(36);            // 36^6
    while (t.length < 6) t = '0' + t;
    return t;
  }

  // Added slots never repeat: the programme keeps slotSeq = { [dayId]: highest n ever handed out }, so a slot that
  // was removed is never given again (old session ticks keyed on it can never attach to a new item).
  // tag (optional, see addItem): what keeps the slots of two devices apart when both count the same n.
  function newSlot(plans, prog, day, tag) {
    var used = allSlots(plans);
    var prefix = day.id + '-x';
    var suffix = typeof tag === 'string' ? tag.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
    if (suffix) suffix = '-' + suffix;
    var n = 0;
    Object.keys(used).forEach(function (s) {
      if (s.indexOf(prefix) === 0) {
        var m = /^(\d+)(?:-[a-z0-9]+)?$/.exec(s.slice(prefix.length));     // '<n>' or '<n>-<tag>'
        var k = m ? +m[1] : 0;
        if (k > n) n = k;
      }
    });
    if (!isObj(prog.slotSeq)) prog.slotSeq = {};
    var seq = prog.slotSeq[day.id];
    if (isNum(seq) && seq > n) n = seq;
    n += 1;
    while (used[prefix + n + suffix]) n += 1;
    prog.slotSeq[day.id] = n;
    return prefix + n + suffix;
  }

  function blockFor(ex) {
    if (ex.category === 'skill') return 'skill';
    if (ex.category === 'core') return 'core';
    if (ex.category === 'mobility') return 'mobility';
    return 'strength';
  }

  function addItem(plans, programmeId, dayId, exerciseId, opts) {
    opts = opts || {};
    var day = dayOf(plans, programmeId, dayId);
    var ex = lookupExercise(exerciseId, opts.exercise);
    if (!day || !ex) return null;
    if (!Array.isArray(day.items)) day.items = [];
    var d = ex.dosage || {};
    var sets = opts.sets;
    if (isNum(sets)) sets = [sets, sets];
    sets = pair(sets, pair(d.sets, defaultSets(ex)));
    var range = pair(opts.range, pair(d.range, defaultRange(ex)));
    var rb = restBits(ex);
    var drill = ex.kind === 'drill';
    var item = {
      slot: newSlot(plans, programme(plans, programmeId), day, opts.tag),
      block: typeof opts.block === 'string' ? opts.block : blockFor(ex),
      exerciseId: ex.id,
      altExerciseId: null,
      sets: [sets[0], sets[1]],
      range: [range[0], range[1]],
      unit: ex.unit === 'sec' ? 'sec' : 'reps',
      perSide: ex.perSide === true,
      rest: rb.rest,
      restSec: rb.restSec,
      rir: drill ? null : clone(pair(d.rir, null)),
      note: arr(ex.cues).length ? ex.cues[0] : '',
      optional: false,
      light: false
    };
    day.items.splice(newItemIndex(day), 0, item);
    return item;
  }
  // Where a new exercise goes in a day: in front of the cool-down routine, or at the end.
  function newItemIndex(day) {
    for (var i = day.items.length - 1; i >= 0; i--) {
      var it = day.items[i];
      if (isRoutineItem(it) && (it.routine === 'cooldown' || it.block === 'cooldown')) return i;
    }
    return day.items.length;
  }

  function removeItem(plans, slot) {
    var f = findItem(plans, slot);
    if (!f) return false;
    f.day.items.splice(f.index, 1);
    return true;
  }

  function updateItem(plans, slot, patch) {
    var f = findItem(plans, slot);
    if (!f) return null;
    if (isObj(patch)) {
      Object.keys(patch).forEach(function (k) {
        if (k === 'slot') return;
        f.item[k] = clone(patch[k]);
      });
    }
    return f.item;
  }

  function moveItem(plans, slot, delta) {
    var f = findItem(plans, slot);
    if (!f || !isNum(delta) || Math.floor(delta) !== delta || delta === 0) return false;
    var to = f.index + delta;
    if (to < 0 || to >= f.day.items.length) return false;
    var moved = f.day.items.splice(f.index, 1)[0];
    f.day.items.splice(to, 0, moved);
    return true;
  }

  /* Undo for the plan. Both work from a copy of the plans taken BEFORE the action and put back only what that action
     changed, into the plan as it is NOW. A change that arrived from the user's other device in the seconds between
     the action and its Undo therefore stays (restoring the whole copy would undo it too, on both devices). */
  var SWAP_FIELDS = ['exerciseId', 'range', 'unit', 'perSide', 'note', 'altExerciseId'];     // what swapExercise sets
  function restoreSwap(plans, before, slots, exerciseId) {
    var done = [];
    if (!isObj(plans) || !isObj(before)) return done;
    arr(slots).forEach(function (slot) {
      var now = findItem(plans, slot), was = findItem(before, slot);
      if (!now || !was || isRoutineItem(now.item) || isRoutineItem(was.item)) return;
      if (typeof exerciseId === 'string' && now.item.exerciseId !== exerciseId) return;   // swapped again since: not ours to undo
      SWAP_FIELDS.forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(was.item, k)) now.item[k] = clone(was.item[k]); else delete now.item[k];
      });
      done.push(slot);
    });
    return done;
  }
  function restoreItem(plans, before, slot) {
    if (!isObj(plans) || !isObj(before) || findItem(plans, slot)) return false;
    var was = findItem(before, slot);
    var day = was ? dayOf(plans, was.programme.id, was.day.id) : null;
    if (!day) return false;
    if (!Array.isArray(day.items)) day.items = [];
    var indexNow = function (s) {
      if (typeof s !== 'string') return -1;
      for (var k = 0; k < day.items.length; k++) if (day.items[k] && day.items[k].slot === s) return k;
      return -1;
    };
    var old = arr(was.day.items), at = -1, i, j;
    for (i = was.index - 1; i >= 0 && at < 0; i--) { j = indexNow(old[i] && old[i].slot); if (j >= 0) at = j + 1; }   // behind the nearest earlier neighbour
    for (i = was.index + 1; i < old.length && at < 0; i++) { j = indexNow(old[i] && old[i].slot); if (j >= 0) at = j; }  // or in front of the nearest later one
    if (at < 0) at = newItemIndex(day);
    day.items.splice(at, 0, clone(was.item));
    return true;
  }

  function resetProgramme(plans, programmeId) {
    var lib = Lib.programme(programmeId);
    if (!lib || !isObj(plans)) return null;
    if (!isObj(plans.programmes)) plans.programmes = {};
    var old = plans.programmes[programmeId];
    var seq = isObj(old) && isObj(old.slotSeq) ? clone(old.slotSeq) : null;
    var first = firstDay(plans, programmeId);
    plans.programmes[programmeId] = clone(lib);
    if (seq) plans.programmes[programmeId].slotSeq = seq;      // retired added slots stay retired
    if (first !== null) setFirstDay(plans, programmeId, first);  // the week keeps starting on the weekday that was chosen
    return plans.programmes[programmeId];
  }

  /* ------------------------------------------------------------------ sessions ---- */

  function resolveDay(day) {
    var out = [];
    arr(day && day.items).forEach(function (item) {
      if (!isObj(item)) return;
      if (isRoutineItem(item)) {
        var routine = Lib.routine(item.routine);
        out.push({
          type: 'routine', item: item, routine: routine,
          drills: arr(routine && routine.items).map(function (r) {
            return {
              exercise: exOf(r.exerciseId), dose: r.dose, sets: r.sets, note: r.note,
              key: item.slot + ':' + r.exerciseId
            };
          })
        });
      } else {
        var exercise = exOf(item.exerciseId);
        var drill = (exercise && exercise.kind === 'drill') || item.unit === 'min';
        out.push({
          type: drill ? 'drill' : 'work', item: item, exercise: exercise,
          alt: item.altExerciseId ? (exOf(item.altExerciseId) || null) : null
        });
      }
    });
    return out;
  }

  function emptyRow() { return { value: null, rir: null, done: false }; }

  function newSession(o) {
    o = o || {};
    var day = o.day || {};
    var prog = o.programme || {};
    var s = {
      id: o.id, date: o.date, updatedAt: o.now,
      programmeId: prog.id || null, dayId: day.id || null,
      title: day.title || 'Extra session',
      startedAt: isNum(o.now) ? o.now : null, finishedAt: null,
      checks: {}, items: [], note: ''
    };
    resolveDay(day).forEach(function (e) {
      if (e.type === 'work') s.items.push(itemFromPlan(e.item));
    });
    return s;
  }

  function planTarget(it) {
    return {
      sets: clone(it.sets), range: clone(it.range), unit: it.unit === 'sec' ? 'sec' : 'reps',
      restSec: isNum(it.restSec) ? it.restSec : null, rir: it.rir ? clone(it.rir) : null,
      perSide: it.perSide === true
    };
  }
  /* 20 is the most sets the target sheet lets you ask for. Holding to it here keeps a damaged plan (a hand-edited
     backup, a bad sync file) from building millions of rows and freezing Today. */
  var MAX_ROWS = 20;
  function planRows(it) {
    var want = Math.floor(pair(it.sets, [1, 1])[0]);                       // the prescribed minimum number of sets
    var rowCount = want >= 1 ? Math.min(MAX_ROWS, want) : 1;               // NaN and anything below 1 give one row
    var rows = [];
    for (var r = 0; r < rowCount; r++) rows.push(emptyRow());
    return rows;
  }
  function itemFromPlan(it) {
    return {
      slot: it.slot, exerciseId: it.exerciseId, target: planTarget(it), sets: planRows(it),
      pain: false, note: '', skipped: false
    };
  }

  /* Bring an unfinished session that follows a plan day in step with the day after the plan was edited. */
  function syncSession(session, day) {
    if (!isObj(session) || session.deleted || !isObj(day) || day.id == null) return false;
    if (session.finishedAt !== null && session.finishedAt !== undefined) return false;
    if (session.dayId !== day.id || !Array.isArray(session.items)) return false;
    var work = resolveDay(day).filter(function (e) { return e.type === 'work' && typeof e.item.slot === 'string'; });
    var order = {};                                   // slot -> position in the plan
    work.forEach(function (e, i) { order[e.item.slot] = i; });
    var changed = false;
    var items = session.items;
    var hasDone = function (it) { return doneRows(it).length > 0; };

    // (b) remove untouched items whose slot left the day
    for (var i = items.length - 1; i >= 0; i--) {
      var it = items[i];
      if (!isObj(it) || typeof it.slot !== 'string' || order[it.slot] !== undefined) continue;
      if (!hasDone(it) && !it.note && !it.pain) { items.splice(i, 1); changed = true; }
    }
    // (c) re-point untouched items whose plan exercise changed
    var present = {};
    items.forEach(function (it) { if (isObj(it) && typeof it.slot === 'string') present[it.slot] = it; });
    work.forEach(function (e) {
      var it = present[e.item.slot];
      if (!it || it.exerciseId === e.item.exerciseId || hasDone(it)) return;
      it.exerciseId = e.item.exerciseId;
      it.target = planTarget(e.item);
      it.sets = planRows(e.item);
      changed = true;
    });
    // (a) insert the plan's work items the session lacks, in plan order
    work.forEach(function (e, k) {
      if (present[e.item.slot]) return;
      var after = -1, before = -1;
      items.forEach(function (it, idx) {
        var o = isObj(it) && typeof it.slot === 'string' ? order[it.slot] : undefined;
        if (o === undefined) return;
        if (o < k) after = idx;
        else if (before < 0) before = idx;
      });
      var at = after >= 0 ? after + 1 : (before >= 0 ? before : 0);
      var fresh = itemFromPlan(e.item);
      items.splice(at, 0, fresh);
      present[fresh.slot] = fresh;
      changed = true;
    });
    return changed;
  }

  function blankSession(o) {
    o = o || {};
    return {
      id: o.id, date: o.date, updatedAt: o.now, programmeId: null, dayId: null, title: 'Extra session',
      startedAt: isNum(o.now) ? o.now : null, finishedAt: null, checks: {}, items: [], note: ''
    };
  }

  function addExercise(session, exerciseId, exercise) {
    var ex = lookupExercise(exerciseId, exercise);
    var target = null;
    if (ex) {
      var d = ex.dosage || {};
      var rb = restBits(ex);
      target = {
        sets: clone(pair(d.sets, defaultSets(ex))), range: clone(pair(d.range, defaultRange(ex))),
        unit: ex.unit === 'sec' ? 'sec' : 'reps', restSec: rb.restSec,
        rir: ex.kind === 'drill' ? null : clone(pair(d.rir, null)), perSide: ex.perSide === true
      };
    }
    var item = {
      slot: null, exerciseId: exerciseId, target: target, sets: [emptyRow()],
      pain: false, note: '', skipped: false
    };
    if (!Array.isArray(session.items)) session.items = [];
    session.items.push(item);
    return item;
  }

  function live(sessions) {
    return arr(sessions).filter(function (s) { return isObj(s) && !s.deleted; });
  }

  function sessionFor(sessions, dateStr, dayId) {
    var want = dayId === undefined ? null : dayId;
    var bestS = null;
    live(sessions).forEach(function (s) {
      if (s.date !== dateStr) return;
      if ((s.dayId === undefined ? null : s.dayId) !== want) return;
      if (!bestS || (isNum(s.updatedAt) ? s.updatedAt : 0) >= (isNum(bestS.updatedAt) ? bestS.updatedAt : 0)) bestS = s;
    });
    return bestS;
  }

  function doneRows(item) {
    return arr(item && item.sets).filter(function (r) { return isObj(r) && r.done === true; });
  }

  function itemPlanned(item) {
    var t = item && item.target;
    if (isObj(t) && Array.isArray(t.sets) && isNum(t.sets[0]) && t.sets[0] > 0) return t.sets[0];
    return Math.max(1, arr(item && item.sets).length);
  }

  function sessionChecks(session) {
    return isObj(session && session.checks) ? session.checks : {};
  }

  function sessionStats(session, day) {
    var st = {
      setsDone: 0, setsLogged: 0, setsPlanned: 0, itemsDone: 0, itemsTotal: 0,
      checksDone: 0, checksTotal: 0, pct: 0, durationMin: null
    };
    if (!isObj(session)) return st;
    arr(session.items).forEach(function (item) {
      if (!isObj(item) || item.skipped === true) return;
      var planned = itemPlanned(item);
      var done = doneRows(item).length;
      var counted = Math.min(done, planned);
      st.setsPlanned += planned;
      st.setsDone += counted;
      st.setsLogged += done;
      st.itemsTotal += 1;
      if (counted >= planned) st.itemsDone += 1;
    });
    var checks = sessionChecks(session);
    if (day) {
      resolveDay(day).forEach(function (e) {
        if (e.type === 'drill') {
          st.checksTotal += 1;
          if (checks[e.item.slot] === true) st.checksDone += 1;
        } else if (e.type === 'routine') {
          st.checksTotal += 1;
          var all = e.drills.length > 0 && e.drills.every(function (d) { return checks[d.key] === true; });
          if (checks[e.item.slot] === true || all) st.checksDone += 1;
        }
      });
    } else {
      st.checksDone = Object.keys(checks).filter(function (k) { return checks[k] === true; }).length;
    }
    var denom = st.setsPlanned + st.checksTotal;
    st.pct = denom > 0 ? Math.min(1, (st.setsDone + st.checksDone) / denom) : 0;
    if (isNum(session.startedAt) && isNum(session.finishedAt) && session.finishedAt >= session.startedAt) {
      st.durationMin = Math.round((session.finishedAt - session.startedAt) / 60000);
    }
    return st;
  }

  function isEmpty(session) {
    if (!isObj(session)) return true;
    if (text(session.note)) return false;
    var checks = sessionChecks(session);
    if (Object.keys(checks).some(function (k) { return checks[k] === true; })) return false;
    return !arr(session.items).some(function (item) {
      return isObj(item) && (text(item.note) || doneRows(item).length > 0);
    });
  }

  function counted(sessions) {
    return live(sessions).filter(function (s) { return dayNum(s.date) !== null && !isEmpty(s); });
  }

  /* ------------------------------------------------------------------ history ---- */

  function validSets(item) {
    return doneRows(item).filter(function (r) { return isNum(r.value) && r.value > 0; });
  }

  function newestFirst(a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return (isNum(b.updatedAt) ? b.updatedAt : 0) - (isNum(a.updatedAt) ? a.updatedAt : 0);
  }

  function history(sessions, exerciseId) {
    var out = [];
    live(sessions).forEach(function (s) {
      if (dayNum(s.date) === null) return;
      var rows = [], pain = false, notes = [], hit = false;
      arr(s.items).forEach(function (item) {
        if (!isObj(item) || item.exerciseId !== exerciseId) return;
        var sets = validSets(item);
        if (!sets.length) return;
        hit = true;
        sets.forEach(function (r) { rows.push({ value: r.value, rir: isNum(r.rir) ? r.rir : null }); });
        if (item.pain === true) pain = true;
        if (text(item.note)) notes.push(text(item.note));
      });
      if (!hit) return;
      var rirs = rows.filter(function (r) { return r.rir !== null; });
      out.push({
        date: s.date, sessionId: s.id, sets: rows,
        best: Math.max.apply(null, rows.map(function (r) { return r.value; })),
        total: rows.reduce(function (a, r) { return a + r.value; }, 0),
        avgRir: rirs.length ? Math.round(rirs.reduce(function (a, r) { return a + r.rir; }, 0) / rirs.length * 10) / 10 : null,
        pain: pain, note: notes.join(' / '), updatedAt: s.updatedAt
      });
    });
    out.sort(newestFirst);
    out.forEach(function (e) { delete e.updatedAt; });
    return out;
  }

  function lastTime(sessions, exerciseId, beforeDate) {
    var h = history(sessions, exerciseId);
    for (var i = 0; i < h.length; i++) if (h[i].date < beforeDate) return h[i];
    return null;
  }

  function bests(sessions) {
    var out = {};
    var list = live(sessions).filter(function (s) { return dayNum(s.date) !== null; });
    list.sort(function (a, b) { return -newestFirst(a, b); });       // oldest first, so a tie keeps the earliest
    list.forEach(function (s) {
      arr(s.items).forEach(function (item) {
        if (!isObj(item) || typeof item.exerciseId !== 'string') return;
        validSets(item).forEach(function (r) {
          var cur = out[item.exerciseId];
          if (!cur || r.value > cur.value) out[item.exerciseId] = { value: r.value, date: s.date, sessionId: s.id };
        });
      });
    });
    return out;
  }

  function best(sessions, exerciseId) {
    return bests(sessions)[exerciseId] || null;
  }

  function goalFor(settings, exerciseId) {
    var g = isObj(settings) && isObj(settings.goals) ? settings.goals[exerciseId] : undefined;
    if (isNum(g) && g > 0) return g;
    var ex = exOf(exerciseId);
    return ex && isNum(ex.goal) ? ex.goal : null;
  }

  function progressFrom(bestRec, goal) {
    var b = bestRec ? bestRec.value : null;
    if (goal === null) return { goal: null, best: b, pct: 0, reached: false };
    return { goal: goal, best: b, pct: b === null ? 0 : Math.min(1, b / goal), reached: b !== null && b >= goal };
  }

  function goalProgress(sessions, settings, exerciseId) {
    return progressFrom(best(sessions, exerciseId), goalFor(settings, exerciseId));
  }

  /* ------------------------------------------------------------------ progression ---- */

  function hasTarget(item) {
    var t = item && item.target;
    return isObj(t) && pair(t.sets, null) !== null && pair(t.range, null) !== null;
  }

  function moveUpAdvice(item) {
    var res = { ready: false, nextId: null, title: '', text: '' };
    if (!isObj(item)) return res;
    var ex = exOf(item.exerciseId);
    if (item.pain === true) {
      res.title = 'Hold off for now';
      res.text = 'You flagged pain on this move, so stay where you are for now and cut back until it is pain-free.';
      return res;
    }
    if (!hasTarget(item)) {
      res.title = 'No target to check';
      res.text = 'This move has no target, so there is nothing to compare your sets with. Log your sets and judge by feel.';
      return res;
    }
    var t = item.target, top = t.range[1], minSets = t.sets[0], word = unitWord(t.unit, top);
    var done = doneRows(item);
    if (done.length < minSets) {
      var left = minSets - done.length;
      res.title = 'Not yet';
      res.text = 'You need ' + minSets + (minSets === 1 ? ' set' : ' sets') + ' for this move and have logged ' + done.length + '. ' +
        'Finish ' + (left === 1 ? 'the last one' : 'the other ' + left) + ' before you think about moving up.';
      return res;
    }
    var short = done.filter(function (r) { return !(isNum(r.value) && r.value >= top); });
    if (short.length) {
      res.title = 'Not yet';
      res.text = short.length === 1
        ? 'One set is short of the top of the range. Every set needs to reach ' + top + ' ' + word + ' with good form.'
        : short.length + ' sets are short of the top of the range. Every set needs to reach ' + top + ' ' + word + ' with good form.';
      return res;
    }
    res.ready = true;
    var next = ex && ex.next ? exOf(ex.next) : null;
    if (next) {
      res.nextId = next.id;
      res.title = 'Ready for the next step';
      res.text = 'Every set reached ' + top + ' ' + word + ' with good form. Next time, try ' + next.name +
        ' and start at the low end of its range.';
    } else {
      res.title = 'Top of the range';
      res.text = 'Every set reached ' + top + ' ' + word + ' with good form. There is no harder version of this move ' +
        'in the library, so ' + (t.unit === 'sec' ? 'add a set or hold for a few seconds longer.' : 'add a set or slow the tempo.');
    }
    return res;
  }

  function backOffAdvice(item) {
    var res = { suggest: false, prevId: null, title: '', text: '' };
    if (!isObj(item) || item.pain !== true) return res;
    var ex = exOf(item.exerciseId);
    var prev = ex && ex.prev ? exOf(ex.prev) : null;
    res.suggest = true;
    res.title = 'Cut back';
    if (prev) {
      res.prevId = prev.id;
      res.text = 'You flagged pain on this move. Next time, cut back to ' + prev.name + ' until it feels pain-free. ' +
        'Your rule: ' + RULE_PAIN;
    } else {
      res.text = 'You flagged pain on this move. Next time, cut back: do fewer sets or swap in an easier move until it feels pain-free. ' +
        'Your rule: ' + RULE_PAIN;
    }
    return res;
  }

  function effortNote(item) {
    if (!isObj(item)) return null;
    var rirs = doneRows(item).filter(function (r) { return isNum(r.rir); }).map(function (r) { return r.rir; });
    if (!rirs.length) return null;
    var ex = exOf(item.exerciseId);
    var t = hasTarget(item) ? item.target : null;
    var unit = t ? t.unit : (ex ? ex.unit : null);
    var holdOrSkill = (ex && ex.category === 'skill') || unit === 'sec';
    if (holdOrSkill && rirs.some(function (r) { return r === 0; })) {
      return 'You took a set to failure on a skill or hold. Stop one rep, or a few seconds, earlier so your form stays clean.';
    }
    var tr = t && pair(t.rir, null);
    if (tr && rirs.length >= 2 && rirs.every(function (r) { return r >= tr[1] + 2; })) {
      return 'Every set felt much easier than planned. Next time push a little closer to the top of the range.';
    }
    return null;
  }

  function placement(path, answers) {
    var qs = arr(path && path.placement);
    var steps = arr(path && path.steps).length;
    var idx = 0;
    for (var i = 0; i < qs.length; i++) {
      if (arr(answers)[i] !== true) break;
      if (isNum(qs[i].yes)) idx = qs[i].yes;
    }
    return Math.max(0, Math.min(steps ? steps - 1 : 0, idx));
  }

  function pathStatus(path, sessions, settings) {
    var lv = isObj(settings) && isObj(settings.pathLevels) && path ? settings.pathLevels[path.id] : undefined;
    var level = isNum(lv) ? lv : null;
    var bs = bests(sessions);
    var steps = arr(path && path.steps).map(function (s) {
      var p = progressFrom(bs[s.exerciseId] || null, goalFor(settings, s.exerciseId));
      return { exerciseId: s.exerciseId, best: p.best, goal: p.goal, reached: p.reached, current: false };
    });
    if (steps.length) {
      var cur = steps.length - 1;
      for (var i = level === null ? 0 : Math.max(0, level); i < steps.length; i++) {
        if (!steps[i].reached) { cur = i; break; }
      }
      steps[cur].current = true;
    }
    return { level: level, steps: steps };
  }

  /* ------------------------------------------------------------------ calendar ---- */

  function sessionsByDate(sessions) {
    var map = {};
    counted(sessions).forEach(function (s) { (map[s.date] = map[s.date] || []).push(s); });
    return map;
  }

  function dayStatus(date, today, planned, plans, list, since) {
    if (list.length) {
      if (!planned || planned.type === 'rest') return 'done';
      var best = 'partial';
      list.forEach(function (s) {
        var ok = s.finishedAt != null && isNum(s.finishedAt);
        /* An unfinished session is measured against the plan day it follows, not against the day the plan now has
           on that date: after the week was moved those differ for every earlier date. */
        var own = !ok && s.dayId ? dayById(plans, s.dayId) : null;
        if (own) ok = sessionStats(s, own).pct >= 0.8;
        if (ok) best = 'done';
      });
      return best;
    }
    if (since && date < since) return 'none';
    if (!planned) return 'none';
    if (planned.type === 'rest') return 'rest';
    return date < today ? 'missed' : 'planned';
  }

  function weekOf(sessions, plans, dateStr, opts) {
    var since = opts && dayNum(opts.since) !== null ? opts.since : null;
    var start = mondayOf(dateStr);
    var byDate = sessionsByDate(sessions);
    var prog = programme(plans);
    var weekly = !!prog && prog.schedule !== 'flex';
    var out = { start: start, days: [], done: 0, planned: 0 };
    if (start === null) return out;
    for (var i = 0; i < 7; i++) {
      var date = addDays(start, i);
      var planDay = null;
      if (weekly) {
        var f = dayFor(plans, date);
        planDay = f ? f.day : null;
      }
      var planned = planDay ? { title: planDay.title, type: planDay.type } : null;
      var list = byDate[date] || [];
      var status = dayStatus(date, dateStr, planned, plans, list, since);
      out.days.push({
        date: date, dow: dowOf(date), isToday: date === dateStr, planned: planned,
        sessionIds: list.map(function (s) { return s.id; }), status: status
      });
      if (status === 'done') out.done += 1;
      if (planned && planned.type !== 'rest') out.planned += 1;
    }
    if (prog && !weekly) out.planned = Array.isArray(prog.perWeek) && isNum(prog.perWeek[0]) ? prog.perWeek[0] : 0;
    return out;
  }

  function month(sessions, year, month0) {
    var first = pad(year, 4) + '-' + pad(month0 + 1, 2) + '-01';
    var firstN = dayNum(first);
    if (firstN === null) return [];
    var lastN = Math.round(Date.UTC(year, month0 + 1, 0) / 86400000);   // last day of the month
    var byDate = sessionsByDate(sessions);
    var gridStart = dayNum(mondayOf(first));
    var weeks = [];
    for (var n = gridStart; n <= lastN; n += 7) {
      var week = [];
      for (var k = 0; k < 7; k++) {
        var date = fromDayNum(n + k);
        week.push({ date: date, inMonth: n + k >= firstN && n + k <= lastN, count: (byDate[date] || []).length });
      }
      weeks.push(week);
    }
    return weeks;
  }

  function consistency(sessions, dateStr) {
    var list = counted(sessions);
    var today = dayNum(dateStr);
    var res = { thisWeek: 0, last7: 0, last28: 0, weeksInARow: 0, total: list.length };
    if (today === null) return res;
    var weekStart = dayNum(mondayOf(dateStr));
    var perWeek = {};
    list.forEach(function (s) {
      var n = dayNum(s.date);
      if (n >= weekStart && n <= weekStart + 6) res.thisWeek += 1;
      if (n <= today && n > today - 7) res.last7 += 1;
      if (n <= today && n > today - 28) res.last28 += 1;
      var w = dayNum(mondayOf(s.date));
      perWeek[w] = (perWeek[w] || 0) + 1;
    });
    var w = weekStart;
    if ((perWeek[w] || 0) < 2) w -= 7;
    while ((perWeek[w] || 0) >= 2) { res.weeksInARow += 1; w -= 7; }
    return res;
  }

  function weekNumber(settings, dateStr) {
    var s = isObj(settings) ? settings.startedOn : null;
    var diff = daysBetween(s, dateStr);
    if (diff === null || diff < 0) return null;
    return Math.floor(diff / 7) + 1;
  }

  /* ------------------------------------------------------------------ export ---- */

  root.CaliLogic = {
    ensurePlans: ensurePlans, programme: programme, dayFor: dayFor, firstDay: firstDay, setFirstDay: setFirstDay, findItem: findItem,
    swapExercise: swapExercise, addItem: addItem, removeItem: removeItem, updateItem: updateItem,
    slotTag: slotTag, moveItem: moveItem, restoreSwap: restoreSwap, restoreItem: restoreItem, resetProgramme: resetProgramme,
    resolveDay: resolveDay, newSession: newSession, blankSession: blankSession, addExercise: addExercise,
    sessionFor: sessionFor, syncSession: syncSession, sessionStats: sessionStats, isEmpty: isEmpty,
    history: history, lastTime: lastTime, best: best, bests: bests, goalFor: goalFor, goalProgress: goalProgress,
    moveUpAdvice: moveUpAdvice, backOffAdvice: backOffAdvice, effortNote: effortNote,
    placement: placement, pathStatus: pathStatus,
    weekOf: weekOf, month: month, consistency: consistency, weekNumber: weekNumber,
    addDays: addDays, dowOf: dowOf, mondayOf: mondayOf, daysBetween: daysBetween
  };
})(window);
