#!/usr/bin/env node
/*
 * tools/test-logic.js - tests for js/logic.js (window.CaliLogic).
 *
 * Run:   node tools/test-logic.js
 * Prints one line per check ("ok   <name>" or "FAIL <name>  -- <details>"), then a summary, and exits with code 1
 * when any check failed. No test framework, no dependencies.
 *
 * js/library.js and js/logic.js are loaded, in that order, into ONE vm sandbox where a bare object stands in for
 * window (which also proves that neither file needs a DOM). Expectations come from the library data wherever they
 * can (ids, ranges, next/prev), never from its prose.
 *
 * Sections: plans - sessions (including syncSession) - history - progression - calendar - robustness
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const win = {};
const sandbox = { window: win };
vm.createContext(sandbox);
for (const f of ['library.js', 'logic.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sandbox, { filename: f });
}
const Lib = win.CaliLib;
const L = win.CaliLogic;

let passed = 0, failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok   ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL ' + name + '  -- ' + String(e && e.message || e).split('\n')[0]);
  }
}
const clone = (v) => JSON.parse(JSON.stringify(v));
// Compared through JSON because values built inside the vm have another Array prototype.
const eq = (a, b) => assert.deepStrictEqual(clone(a), clone(b));
// Values built inside the vm have another Array prototype; this makes them comparable with deepStrictEqual.
const plain = (v) => clone(v);

// ---------------------------------------------------------------------------------------------- builders
function freshPlans() {
  const p = { updatedAt: 1, libVersion: 0, active: 'home', programmes: {} };
  L.ensurePlans(p);
  return p;
}
function row(value, rir, done) { return { value, rir: rir === undefined ? null : rir, done: done !== false }; }
function sess(id, date, items, extra) {
  return Object.assign({
    id, date, updatedAt: 1000, programmeId: null, dayId: null, title: 'Extra session',
    startedAt: null, finishedAt: null, checks: {}, items: items || [], note: ''
  }, extra || {});
}
function item(exerciseId, sets, extra) {
  return Object.assign({ slot: null, exerciseId, target: null, sets, pain: false, note: '', skipped: false }, extra || {});
}
function target(sets, range, unit, rir) {
  return { sets, range, unit: unit || 'reps', restSec: 60, rir: rir === undefined ? [1, 2] : rir, perSide: false };
}
const homeDay = (plans, dow) => plans.programmes.home.days.find((d) => d.dow === dow);
const slotsOf = (plans) => {
  const out = [];
  for (const k of Object.keys(plans.programmes)) for (const d of plans.programmes[k].days) for (const i of d.items) out.push(i.slot);
  return out;
};

// ====================================================================================== plans
check('API: every documented function exists', () => {
  const names = ['ensurePlans', 'programme', 'dayFor', 'findItem', 'swapExercise', 'addItem', 'removeItem', 'updateItem',
    'moveItem', 'resetProgramme', 'resolveDay', 'newSession', 'blankSession', 'addExercise', 'sessionFor', 'syncSession', 'sessionStats',
    'isEmpty', 'history', 'lastTime', 'best', 'bests', 'goalFor', 'goalProgress', 'moveUpAdvice', 'backOffAdvice',
    'effortNote', 'placement', 'pathStatus', 'weekOf', 'month', 'consistency', 'weekNumber'];
  for (const n of names) assert.strictEqual(typeof L[n], 'function', n);
});

check('ensurePlans: empty object gets both programmes, active home, libVersion', () => {
  const p = {};
  assert.strictEqual(L.ensurePlans(p), true);
  eq(Object.keys(p.programmes).sort(), ['gym', 'home']);
  assert.strictEqual(p.active, 'home');
  assert.strictEqual(p.libVersion, Lib.VERSION);
  eq(plain(p.programmes.home), plain(Lib.programme('home')));
});
check('ensurePlans: programmes are deep copies (never the library objects)', () => {
  const p = freshPlans();
  assert.notStrictEqual(p.programmes.home, Lib.programme('home'));
  assert.notStrictEqual(p.programmes.home.days[0].items[0], Lib.programme('home').days[0].items[0]);
  p.programmes.home.days[0].items[1].range[1] = 999;
  assert.notStrictEqual(Lib.programme('home').days[0].items[1].range[1], 999);
});
check('ensurePlans: partial plans only gain the missing programme', () => {
  const home = clone(Lib.programme('home'));
  home.days[0].title = 'My Monday';
  const p = { updatedAt: 5, libVersion: Lib.VERSION, active: 'home', programmes: { home } };
  assert.strictEqual(L.ensurePlans(p), true);
  assert.strictEqual(p.programmes.home.days[0].title, 'My Monday');
  assert.strictEqual(p.programmes.home, home);
  eq(plain(p.programmes.gym), plain(Lib.programme('gym')));
});
check('ensurePlans: a customised complete plan is left alone and reports no change', () => {
  const p = freshPlans();
  p.active = 'gym';
  p.programmes.gym.days[0].items[1].sets = [5, 5];
  const before = clone(p);
  assert.strictEqual(L.ensurePlans(p), false);
  eq(clone(p), before);
});
check('ensurePlans: invalid active and stale libVersion are repaired, broken programme replaced', () => {
  const p = freshPlans();
  p.active = 'nope';
  p.libVersion = 0;
  p.programmes.gym = { id: 'gym' };
  assert.strictEqual(L.ensurePlans(p), true);
  assert.strictEqual(p.active, 'home');
  assert.strictEqual(p.libVersion, Lib.VERSION);
  assert.strictEqual(p.programmes.gym.days.length, 1);
});
check('ensurePlans: non-objects do not throw', () => {
  assert.strictEqual(L.ensurePlans(null), false);
  assert.strictEqual(L.ensurePlans(undefined), false);
});

check('programme: active by default, by id, null for unknown', () => {
  const p = freshPlans();
  assert.strictEqual(L.programme(p), p.programmes.home);
  assert.strictEqual(L.programme(p, 'gym'), p.programmes.gym);
  p.active = 'gym';
  assert.strictEqual(L.programme(p), p.programmes.gym);
  assert.strictEqual(L.programme(p, 'zzz'), null);
  assert.strictEqual(L.programme({}), null);
});

check('dayFor: each weekday of the home programme matches its dow', () => {
  const p = freshPlans();
  // 2024-01-01 is a Monday
  for (let i = 0; i < 7; i++) {
    const date = L.addDays('2024-01-01', i);
    const r = L.dayFor(p, date);
    const dow = (i + 1) % 7;
    assert.strictEqual(r.day.dow, dow, date);
    assert.strictEqual(r.programme.id, 'home');
  }
  assert.strictEqual(L.dayFor(p, '2024-01-07').day.type, 'rest');
});
check('dayFor: gym (flex) gives its single session on any date; explicit programmeId works', () => {
  const p = freshPlans();
  p.active = 'gym';
  const a = L.dayFor(p, '2024-01-01'), b = L.dayFor(p, '2024-01-06');
  assert.strictEqual(a.day.id, p.programmes.gym.days[0].id);
  assert.strictEqual(b.day, a.day);
  p.active = 'home';
  assert.strictEqual(L.dayFor(p, '2024-01-03', 'gym').programme.id, 'gym');
});
check('dayFor: bad date or programme gives null', () => {
  const p = freshPlans();
  assert.strictEqual(L.dayFor(p, 'garbage'), null);
  assert.strictEqual(L.dayFor(p, '2024-01-01', 'zzz'), null);
  assert.strictEqual(L.dayFor(null, '2024-01-01'), null);
});

check('findItem: finds in either programme with day and index; unknown gives null', () => {
  const p = freshPlans();
  const first = p.programmes.gym.days[0].items[2];
  const r = L.findItem(p, first.slot);
  assert.strictEqual(r.item, first);
  assert.strictEqual(r.index, 2);
  assert.strictEqual(r.programme.id, 'gym');
  assert.strictEqual(r.day, p.programmes.gym.days[0]);
  assert.strictEqual(L.findItem(p, 'home-mon-2').programme.id, 'home');
  assert.strictEqual(L.findItem(p, 'nope'), null);
  assert.strictEqual(L.findItem(p, undefined), null);
});

check('swapExercise: one slot - range, unit, perSide, note come from the new exercise; sets, rest, block stay', () => {
  const p = freshPlans();
  const slot = 'home-mon-3';                       // tuck-l-sit (sec)
  const before = clone(L.findItem(p, slot).item);
  before.altExerciseId = 'x';
  L.findItem(p, slot).item.altExerciseId = 'x';
  const target2 = Lib.exercise('pike-push-up');
  const changed = L.swapExercise(p, slot, 'pike-push-up');
  eq(plain(changed), [slot]);
  const it = L.findItem(p, slot).item;
  assert.strictEqual(it.exerciseId, 'pike-push-up');
  eq(plain(it.range), target2.dosage.range);
  assert.strictEqual(it.unit, target2.unit);
  assert.strictEqual(it.perSide, target2.perSide);
  assert.strictEqual(it.note, target2.cues[0]);
  assert.strictEqual(it.altExerciseId, null);
  eq(plain(it.sets), before.sets);
  assert.strictEqual(it.rest, before.rest);
  assert.strictEqual(it.restSec, before.restSec);
  assert.strictEqual(it.block, before.block);
  assert.strictEqual(it.slot, slot);
  // library untouched
  assert.strictEqual(Lib.programme('home').days[0].items[2].exerciseId, 'tuck-l-sit');
});
check('swapExercise: allMatching swaps every matching slot in the same programme only', () => {
  const p = freshPlans();
  const matching = [];
  for (const d of p.programmes.home.days) for (const i of d.items) if (i.exerciseId === 'pull-up') matching.push(i.slot);
  assert.ok(matching.length >= 2, 'library should use pull-up twice on the home programme');
  const gymBefore = p.programmes.gym.days[0].items.find((i) => i.exerciseId === 'pull-up').slot;
  const changed = L.swapExercise(p, matching[0], 'chin-up', { allMatching: true });
  eq(plain(changed.slice().sort()), matching.slice().sort());
  for (const s of matching) assert.strictEqual(L.findItem(p, s).item.exerciseId, 'chin-up');
  assert.strictEqual(L.findItem(p, gymBefore).item.exerciseId, 'pull-up');
});
check('swapExercise: without allMatching other matching slots stay', () => {
  const p = freshPlans();
  const matching = [];
  for (const d of p.programmes.home.days) for (const i of d.items) if (i.exerciseId === 'pull-up') matching.push(i.slot);
  L.swapExercise(p, matching[0], 'chin-up');
  assert.strictEqual(L.findItem(p, matching[1]).item.exerciseId, 'pull-up');
});
check('swapExercise: unknown slot / exercise, routine item and same exercise change nothing', () => {
  const p = freshPlans();
  eq(plain(L.swapExercise(p, 'nope', 'pull-up')), []);
  eq(plain(L.swapExercise(p, 'home-mon-3', 'not-an-exercise')), []);
  eq(plain(L.swapExercise(p, 'home-mon-1', 'pull-up')), []);              // routine item
  eq(plain(L.swapExercise(p, 'home-mon-3', 'tuck-l-sit')), []);
  assert.strictEqual(L.findItem(p, 'home-mon-3').item.exerciseId, 'tuck-l-sit');
});
check('swapExercise: a custom exercise can be passed in opts.exercise', () => {
  const p = freshPlans();
  const custom = { id: 'c-1', name: 'My move', unit: 'sec', perSide: true };
  eq(plain(L.swapExercise(p, 'home-mon-3', 'c-1', { exercise: custom })), ['home-mon-3']);
  const it = L.findItem(p, 'home-mon-3').item;
  assert.strictEqual(it.exerciseId, 'c-1');
  assert.strictEqual(it.unit, 'sec');
  assert.strictEqual(it.perSide, true);
});

check('addItem: lands before the cool-down, valid shape, from the default dosage', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const n = day.items.length;
  const ex = Lib.exercise('dip');
  const it = L.addItem(p, 'home', day.id, 'dip');
  assert.strictEqual(day.items.length, n + 1);
  assert.strictEqual(day.items[n - 1], it);
  assert.strictEqual(day.items[n].routine, 'cooldown');
  eq(plain(it.range), ex.dosage.range);
  eq(plain(it.sets), ex.dosage.sets);
  assert.strictEqual(it.exerciseId, 'dip');
  assert.strictEqual(it.block, 'strength');
  assert.strictEqual(it.unit, ex.unit);
  assert.strictEqual(it.altExerciseId, null);
  assert.strictEqual(it.optional, false);
  assert.strictEqual(it.light, false);
  assert.ok(typeof it.restSec === 'number' && it.restSec > 0);
  assert.ok(/s$/.test(it.rest));
});
check('addItem: options (block, sets number, range) override; day without cool-down appends at the end', () => {
  const p = freshPlans();
  const sat = homeDay(p, 6);
  assert.ok(!sat.items.some((i) => i.routine === 'cooldown'));
  const n = sat.items.length;
  const it = L.addItem(p, 'home', sat.id, 'hollow-body-hold', { block: 'core', sets: 4, range: [15, 25] });
  assert.strictEqual(sat.items[n], it);
  eq(plain(it.sets), [4, 4]);
  eq(plain(it.range), [15, 25]);
  assert.strictEqual(it.block, 'core');
});
check('addItem: skill and drill exercises get matching blocks; drills get no RIR', () => {
  const p = freshPlans();
  const day = homeDay(p, 5);
  assert.strictEqual(L.addItem(p, 'home', day.id, 'frog-stand').block, 'skill');
  const d = L.addItem(p, 'home', day.id, 'downward-dog');
  assert.strictEqual(d.block, 'mobility');
  assert.strictEqual(d.rir, null);
});
check('addItem: slots stay unique and deterministic after several adds and removes', () => {
  const p = freshPlans();
  const day = homeDay(p, 2);
  const made = [];
  for (let i = 0; i < 5; i++) made.push(L.addItem(p, 'home', day.id, 'push-up').slot);
  assert.strictEqual(new Set(made).size, 5);
  L.removeItem(p, made[1]);
  L.removeItem(p, made[4]);
  const more = [L.addItem(p, 'home', day.id, 'dip').slot, L.addItem(p, 'home', day.id, 'dip').slot];
  const all = slotsOf(p);
  assert.strictEqual(new Set(all).size, all.length, 'every slot unique across both programmes');
  for (const m of more) assert.ok(!made.includes(m) || m === made[4], 'no reuse of a live slot');
  // deterministic: the same operations on a fresh copy give the same slots
  const q = freshPlans();
  const dq = homeDay(q, 2);
  const made2 = [];
  for (let i = 0; i < 5; i++) made2.push(L.addItem(q, 'home', dq.id, 'push-up').slot);
  eq(made2, made);
});
check('addItem: a removed added slot is never handed out again (programme.slotSeq counter)', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const a = L.addItem(p, 'home', day.id, 'push-up').slot;
  const b = L.addItem(p, 'home', day.id, 'push-up').slot;
  assert.strictEqual(a, day.id + '-x1');
  assert.strictEqual(b, day.id + '-x2');
  L.removeItem(p, b);                                    // the highest one: the old rule would hand x2 out again
  const c = L.addItem(p, 'home', day.id, 'dip').slot;
  assert.strictEqual(c, day.id + '-x3');
  L.removeItem(p, a); L.removeItem(p, c);
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip').slot, day.id + '-x4');
  assert.strictEqual(p.programmes.home.slotSeq[day.id], 4);
  assert.strictEqual(L.addItem(p, 'home', homeDay(p, 2).id, 'dip').slot, homeDay(p, 2).id + '-x1');   // per day
  // the counter survives a programme reset, so retired slots stay retired
  L.resetProgramme(p, 'home');
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip').slot, day.id + '-x5');
  // a plans object without a counter (older data) still works and starts above the live slots
  const q = freshPlans();
  const qd = homeDay(q, 1);
  qd.items.splice(qd.items.length - 1, 0, Object.assign(clone(qd.items[1]), { slot: qd.id + '-x7' }));
  assert.strictEqual(L.addItem(q, 'home', qd.id, 'dip').slot, qd.id + '-x8');
});
check('addItem: with a tag the slot is <day>-x<n>-<tag>, so two devices that add to the same day do not name the same slot', () => {
  const p = freshPlans(), q = freshPlans();
  const day = homeDay(p, 1);
  const a = L.addItem(p, 'home', day.id, 'push-up', { tag: 'k3f9' }).slot;         // one device
  const b = L.addItem(q, 'home', homeDay(q, 1).id, 'dip', { tag: 'zz01' }).slot;   // the other: same day, same count
  assert.strictEqual(a, day.id + '-x1-k3f9');
  assert.strictEqual(b, day.id + '-x1-zz01');
  assert.strictEqual(L.findItem(p, a).item.exerciseId, 'push-up');
  // the count goes on across tagged and plain slots
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip').slot, day.id + '-x2');
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip', { tag: 'ab12' }).slot, day.id + '-x3-ab12');
  assert.strictEqual(p.programmes.home.slotSeq[day.id], 3);
  // ...also without the counter (older data): the number of a tagged slot is read from its name
  delete p.programmes.home.slotSeq;
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip', { tag: 'cd34' }).slot, day.id + '-x4-cd34');
  // a removed tagged slot is not handed out again, not even with the same tag
  L.removeItem(p, day.id + '-x4-cd34');
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip', { tag: 'cd34' }).slot, day.id + '-x5-cd34');
  // a tag is cleaned to lower-case letters and digits, eight at most; when nothing is left there is no tag
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip', { tag: 'A_b/C-1 2:3456789' }).slot, day.id + '-x6-abc12345');
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip', { tag: '///' }).slot, day.id + '-x7');
  assert.strictEqual(L.addItem(p, 'home', day.id, 'dip', { tag: 42 }).slot, day.id + '-x8');
  const all = slotsOf(p);
  assert.strictEqual(new Set(all).size, all.length, 'every slot unique');
});
check('slotTag: worked out from the exercise, so it is the same on every device and different for every exercise', () => {
  const tags = Lib.EXERCISES.map((e) => L.slotTag(e.id));
  for (const t of tags) assert.ok(/^[a-z0-9]{6}$/.test(t), t);
  assert.strictEqual(new Set(tags).size, tags.length, 'no two library exercises share a tag');
  assert.strictEqual(L.slotTag('dip'), L.slotTag('dip'));
  assert.notStrictEqual(L.slotTag('dip'), L.slotTag('chin-up'));
  // FNV-1a (32 bit) of the id, in base 36: a later app version must give the same tags, or two versions on two
  // devices would name the same exercise differently again
  const fnv = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % Math.pow(36, 6)).toString(36).padStart(6, '0'); };
  for (const id of ['dip', 'chin-up', 'pull-up', 'cmab12cd34ef', 'ท่าใหม่']) assert.strictEqual(L.slotTag(id), fnv(id));
  for (const odd of ['', null, undefined, 42]) assert.ok(/^[a-z0-9]{6}$/.test(L.slotTag(odd)));      // never throws
  // two devices that add the SAME exercise to the same day name the same slot; different exercises never do
  const p = freshPlans(), q = freshPlans();
  const day = homeDay(p, 5).id;
  const add = (plans, id) => L.addItem(plans, 'home', day, id, { tag: L.slotTag(id) }).slot;
  assert.strictEqual(add(p, 'dip'), add(q, 'dip'));
  assert.strictEqual(add(p, 'dip'), day + '-x2-' + L.slotTag('dip'));                               // a second one on the same device is another slot
  assert.notStrictEqual(add(p, 'chin-up'), add(q, 'pull-up'));
});
check('addItem: slot is unique against slots of the other programme too', () => {
  const p = freshPlans();
  const gymDay = p.programmes.gym.days[0];
  const a = L.addItem(p, 'gym', gymDay.id, 'push-up');
  const b = L.addItem(p, 'home', homeDay(p, 1).id, 'push-up');
  assert.notStrictEqual(a.slot, b.slot);
});
check('addItem: unknown programme, day or exercise gives null', () => {
  const p = freshPlans();
  assert.strictEqual(L.addItem(p, 'zzz', 'home-mon', 'push-up'), null);
  assert.strictEqual(L.addItem(p, 'home', 'zzz', 'push-up'), null);
  assert.strictEqual(L.addItem(p, 'home', 'home-mon', 'zzz'), null);
});

check('removeItem: removes the item and reports false for an unknown slot', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const n = day.items.length;
  assert.strictEqual(L.removeItem(p, 'home-mon-4'), true);
  assert.strictEqual(day.items.length, n - 1);
  assert.strictEqual(L.findItem(p, 'home-mon-4'), null);
  assert.strictEqual(L.removeItem(p, 'home-mon-4'), false);
});
check('updateItem: shallow patch, slot is protected, returns the live item', () => {
  const p = freshPlans();
  const r = L.updateItem(p, 'home-mon-3', { sets: [5, 5], note: 'mine', slot: 'hacked' });
  assert.strictEqual(r, L.findItem(p, 'home-mon-3').item);
  eq(plain(r.sets), [5, 5]);
  assert.strictEqual(r.note, 'mine');
  assert.strictEqual(r.slot, 'home-mon-3');
  assert.strictEqual(L.updateItem(p, 'nope', { sets: [1, 1] }), null);
  const patch = { range: [1, 2] };
  L.updateItem(p, 'home-mon-3', patch);
  patch.range[0] = 99;
  eq(plain(L.findItem(p, 'home-mon-3').item.range), [1, 2]);
});
check('moveItem: moves down and up, refuses at both edges and for delta 0', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const ids = () => day.items.map((i) => i.slot);
  const orig = ids();
  assert.strictEqual(L.moveItem(p, orig[2], 1), true);
  eq(ids().slice(2, 4), [orig[3], orig[2]]);
  assert.strictEqual(L.moveItem(p, orig[2], -1), true);
  eq(ids(), orig);
  assert.strictEqual(L.moveItem(p, orig[0], -1), false);
  assert.strictEqual(L.moveItem(p, orig[orig.length - 1], 1), false);
  assert.strictEqual(L.moveItem(p, orig[0], 0), false);
  assert.strictEqual(L.moveItem(p, 'nope', 1), false);
  assert.strictEqual(L.moveItem(p, orig[0], 2), true);
  eq(ids().slice(0, 3), [orig[1], orig[2], orig[0]]);
});
check('restoreSwap: puts back only what the swap changed, and only in the slots that are still there', () => {
  const p = freshPlans();
  const FIELDS = ['exerciseId', 'range', 'unit', 'perSide', 'note', 'altExerciseId'];
  const before = clone(p);
  const changed = L.swapExercise(p, 'home-mon-3', 'dip', { allMatching: true });      // tuck-l-sit is in three days
  eq(changed.slice().sort(), ['home-fri-2', 'home-mon-3', 'home-wed-7']);
  // meanwhile, as if from the other device: a target in one of those slots, another exercise, and one slot removed
  L.updateItem(p, 'home-mon-3', { sets: [7, 7], restSec: 45 });
  L.updateItem(p, 'home-mon-4', { sets: [9, 9] });
  L.removeItem(p, 'home-wed-7');
  const back = L.restoreSwap(p, before, changed);
  eq(back.slice().sort(), ['home-fri-2', 'home-mon-3']);                               // the removed slot is not reported
  for (const slot of back) {
    const now = L.findItem(p, slot).item, was = L.findItem(before, slot).item;
    for (const k of FIELDS) eq(now[k], was[k]);
    assert.strictEqual(now.exerciseId, 'tuck-l-sit');
  }
  eq(L.findItem(p, 'home-mon-3').item.sets, [7, 7]);                                   // not part of a swap: stays
  assert.strictEqual(L.findItem(p, 'home-mon-3').item.restSec, 45);
  eq(L.findItem(p, 'home-mon-4').item.sets, [9, 9]);                                   // nothing else is touched
  assert.strictEqual(L.findItem(p, 'home-wed-7'), null);                               // and nothing comes back by itself
  // everything apart from those fields, the other target and the removal is as it was after the swap
  const expected = clone(before);
  L.updateItem(expected, 'home-mon-3', { sets: [7, 7], restSec: 45 });
  L.updateItem(expected, 'home-mon-4', { sets: [9, 9] });
  L.removeItem(expected, 'home-wed-7');
  eq(p, expected);
  // odd input changes nothing
  eq(L.restoreSwap(p, before, ['nope', 'home-mon-1']), []);                            // unknown slot, a routine item
  eq(L.restoreSwap(p, null, ['home-mon-3']), []);
  eq(L.restoreSwap(p, before, null), []);
  eq(p, expected);
  // told which exercise the swap put in, it leaves a slot alone that holds something else by now (the other device
  // swapped it again in between): Undo takes back its own swap, not somebody else's
  const r = freshPlans(), rb = clone(r);
  const rs = L.swapExercise(r, 'home-mon-3', 'dip', { allMatching: true });
  L.swapExercise(r, 'home-wed-7', 'chin-up');
  eq(L.restoreSwap(r, rb, rs, 'dip').slice().sort(), ['home-fri-2', 'home-mon-3']);
  assert.strictEqual(L.findItem(r, 'home-wed-7').item.exerciseId, 'chin-up');
  assert.strictEqual(L.findItem(r, 'home-mon-3').item.exerciseId, 'tuck-l-sit');
  eq(L.restoreSwap(r, rb, rs, 'dip'), []);                                             // a second Undo finds nothing of its own
});
check('restoreItem: puts a removed exercise back into its day as the day is now', () => {
  const order = (plans, id) => plans.programmes.home.days.find((d) => d.id === id).items.map((i) => i.slot);
  const START = ['home-mon-1', 'home-mon-2', 'home-mon-3', 'home-mon-4', 'home-mon-5', 'home-mon-6', 'home-mon-7'];
  // a. nothing else changed: back in its old place, exactly as it was
  let p = freshPlans(), before = clone(p);
  eq(order(p, 'home-mon'), START);
  L.removeItem(p, 'home-mon-4');
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), true);
  eq(p, before);
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), false);                   // it is there already
  eq(p, before);
  // b. the neighbour in front of it went meanwhile: behind the nearest earlier one that is still there
  p = freshPlans(); before = clone(p);
  L.removeItem(p, 'home-mon-4');
  L.removeItem(p, 'home-mon-3');
  L.updateItem(p, 'home-mon-5', { sets: [9, 9] });
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), true);
  eq(order(p, 'home-mon'), ['home-mon-1', 'home-mon-2', 'home-mon-4', 'home-mon-5', 'home-mon-6', 'home-mon-7']);
  eq(L.findItem(p, 'home-mon-5').item.sets, [9, 9]);
  eq(L.findItem(p, 'home-mon-4').item, L.findItem(before, 'home-mon-4').item);
  // c. the day was reordered and gained an exercise meanwhile: it follows its earlier neighbour to where that is now
  p = freshPlans(); before = clone(p);
  L.removeItem(p, 'home-mon-4');
  L.moveItem(p, 'home-mon-3', 2);                                                      // 1 2 5 6 3 7
  const added = L.addItem(p, 'home', 'home-mon', 'dip', { tag: 'ab12' }).slot;         // 1 2 5 6 3 x1 7
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), true);
  eq(order(p, 'home-mon'), ['home-mon-1', 'home-mon-2', 'home-mon-5', 'home-mon-6', 'home-mon-3', 'home-mon-4', added, 'home-mon-7']);
  // d. nothing in front of it is left: in front of the nearest later neighbour
  p = freshPlans(); before = clone(p);
  L.removeItem(p, 'home-mon-2');
  L.removeItem(p, 'home-mon-1');
  L.removeItem(p, 'home-mon-3');
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-2'), true);
  eq(order(p, 'home-mon'), ['home-mon-2', 'home-mon-4', 'home-mon-5', 'home-mon-6', 'home-mon-7']);
  // e. none of its old neighbours is left: where a new exercise goes
  p = freshPlans(); before = clone(p);
  const mon = p.programmes.home.days.find((d) => d.id === 'home-mon');
  mon.items.length = 0;
  const first = L.addItem(p, 'home', 'home-mon', 'dip').slot;
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), true);
  eq(order(p, 'home-mon'), [first, 'home-mon-4']);
  //    ...which is in front of the cool-down when the day (now made of other items) ends with one
  p = freshPlans(); before = clone(p);
  p.programmes.home.days.find((d) => d.id === 'home-mon').items = [
    { slot: 'other-warm', block: 'warmup', routine: 'warmup', minutes: 5 },
    { slot: 'other-cool', block: 'cooldown', routine: 'cooldown', minutes: 5 }
  ];
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), true);
  eq(order(p, 'home-mon'), ['other-warm', 'home-mon-4', 'other-cool']);
  // f. nothing to put back: unknown slot, no copy, or the day itself is gone
  p = freshPlans(); before = clone(p);
  const same = clone(p);
  assert.strictEqual(L.restoreItem(p, before, 'nope'), false);
  assert.strictEqual(L.restoreItem(p, null, 'home-mon-4'), false);
  eq(p, same);
  L.removeItem(p, 'home-mon-4');
  p.programmes.home.days = p.programmes.home.days.filter((d) => d.id !== 'home-mon');
  assert.strictEqual(L.restoreItem(p, before, 'home-mon-4'), false);
  // the copy is not handed out: changing the restored item does not change "before"
  p = freshPlans(); before = clone(p);
  L.removeItem(p, 'home-mon-4');
  L.restoreItem(p, before, 'home-mon-4');
  L.findItem(p, 'home-mon-4').item.sets[0] = 99;
  assert.notStrictEqual(L.findItem(before, 'home-mon-4').item.sets[0], 99);
});
check('resetProgramme: restores the library copy, only that programme', () => {
  const p = freshPlans();
  L.swapExercise(p, 'home-mon-3', 'pull-up');
  L.addItem(p, 'home', 'home-mon', 'dip');
  p.programmes.gym.days[0].title = 'Mine';
  const r = L.resetProgramme(p, 'home');
  eq(plain(p.programmes.home.slotSeq), { 'home-mon': 1 });             // the slot counter is kept on purpose
  delete p.programmes.home.slotSeq;
  eq(plain(p.programmes.home), plain(Lib.programme('home')));
  assert.strictEqual(r, p.programmes.home);
  assert.notStrictEqual(p.programmes.home, Lib.programme('home'));
  assert.strictEqual(p.programmes.gym.days[0].title, 'Mine');
  assert.strictEqual(L.resetProgramme(p, 'zzz'), null);
});

// ====================================================================================== sessions
check('resolveDay: Monday expands into work / drill / routine entries with the documented keys', () => {
  const p = freshPlans();
  const mon = homeDay(p, 1);
  const es = L.resolveDay(mon);
  assert.strictEqual(es.length, mon.items.length);
  const warm = es[0];
  assert.strictEqual(warm.type, 'routine');
  assert.strictEqual(warm.routine.id, 'warmup');
  assert.strictEqual(warm.drills.length, Lib.routine('warmup').items.length);
  warm.drills.forEach((d, i) => {
    assert.strictEqual(d.key, mon.items[0].slot + ':' + Lib.routine('warmup').items[i].exerciseId);
    assert.strictEqual(d.exercise.id, Lib.routine('warmup').items[i].exerciseId);
    assert.strictEqual(d.dose, Lib.routine('warmup').items[i].dose);
  });
  assert.strictEqual(es[1].type, 'work');
  assert.strictEqual(es[1].exercise.id, 'support-hold');
  assert.strictEqual(es[1].alt, null);
  assert.strictEqual(es[es.length - 1].type, 'routine');
});
check('resolveDay: unit "min" and drill exercises are drills; alt is resolved; a rest day is empty', () => {
  const p = freshPlans();
  const thu = homeDay(p, 4);
  const types = L.resolveDay(thu).map((e) => e.type);
  eq(types, ['routine', 'routine', 'drill']);
  assert.strictEqual(L.resolveDay(thu)[1].routine.id, 'mobility');
  const day = { items: [{ slot: 'a', block: 'strength', exerciseId: 'pull-up', altExerciseId: 'table-row', unit: 'reps' },
    { slot: 'b', block: 'mobility', exerciseId: 'downward-dog', altExerciseId: null, unit: 'sec' }] };
  const es = L.resolveDay(day);
  assert.strictEqual(es[0].alt.id, 'table-row');
  assert.strictEqual(es[0].type, 'work');
  assert.strictEqual(es[1].type, 'drill');
  eq(L.resolveDay(homeDay(p, 0)), []);
  eq(L.resolveDay(null), []);
});
check('resolveDay: unknown exercise ids do not throw', () => {
  const es = L.resolveDay({ items: [{ slot: 'a', exerciseId: 'gone', unit: 'reps' }, { slot: 'b', routine: 'nope' }] });
  assert.strictEqual(es[0].exercise, undefined);
  assert.strictEqual(es[0].type, 'work');
  eq(plain(es[1].drills), []);
});

check('newSession: one item per work entry, target.sets[0] empty rows each, targets copied', () => {
  const p = freshPlans();
  const wed = homeDay(p, 3);
  const s = L.newSession({ id: 's1', date: '2024-01-03', programme: p.programmes.home, day: wed, now: 5000 });
  const works = L.resolveDay(wed).filter((e) => e.type === 'work');
  assert.strictEqual(s.items.length, works.length);
  assert.strictEqual(s.programmeId, 'home');
  assert.strictEqual(s.dayId, wed.id);
  assert.strictEqual(s.title, wed.title);
  assert.strictEqual(s.date, '2024-01-03');
  assert.strictEqual(s.id, 's1');
  assert.strictEqual(s.updatedAt, 5000);
  assert.strictEqual(s.startedAt, 5000);
  assert.strictEqual(s.finishedAt, null);
  eq(plain(s.checks), {});
  s.items.forEach((it, i) => {
    const src = works[i].item;
    assert.strictEqual(it.slot, src.slot);
    assert.strictEqual(it.exerciseId, src.exerciseId);
    assert.strictEqual(it.sets.length, Math.max(1, src.sets[0]));          // F1: one empty row per prescribed set
    it.sets.forEach((r) => eq(plain(r), { value: null, rir: null, done: false }));
    eq(plain(it.target), { sets: src.sets, range: src.range, unit: src.unit, restSec: src.restSec, rir: src.rir, perSide: src.perSide });
    assert.strictEqual(it.pain, false);
    assert.strictEqual(it.skipped, false);
    assert.strictEqual(it.note, '');
  });
  assert.notStrictEqual(s.items[0].target.sets, works[0].item.sets);       // copied, not shared
});
check('newSession: a mobility day with only routines and a walk has no logged items; gym day works too', () => {
  const p = freshPlans();
  const thu = homeDay(p, 4);
  assert.strictEqual(L.newSession({ id: 'a', date: '2024-01-04', programme: p.programmes.home, day: thu, now: 1 }).items.length, 0);
  const g = p.programmes.gym.days[0];
  const s = L.newSession({ id: 'b', date: '2024-01-04', programme: p.programmes.gym, day: g, now: 1 });
  assert.strictEqual(s.programmeId, 'gym');
  assert.strictEqual(s.items.length, g.items.filter((i) => !i.routine && Lib.exercise(i.exerciseId).kind === 'work').length);
});
check('newSession: row count follows target.sets[0] (3 sets -> 3 rows, 1 set -> 1 row, 0 or missing -> 1 row)', () => {
  const mk = (sets) => ({ id: 'd', title: 'T', items: [{ slot: 'd-1', block: 'strength', exerciseId: 'push-up', altExerciseId: null,
    sets, range: [8, 12], unit: 'reps', perSide: false, rest: null, restSec: 60, rir: [1, 2], note: '', optional: false, light: false }] });
  const rows = (sets) => L.newSession({ id: 'x', date: '2024-01-01', programme: { id: 'home' }, day: mk(sets), now: 1 }).items[0].sets.length;
  assert.strictEqual(rows([3, 4]), 3);
  assert.strictEqual(rows([1, 1]), 1);
  assert.strictEqual(rows([0, 2]), 1);
  assert.strictEqual(rows(null), 1);
});
check('setFirstDay: moves the whole week so that its first session falls on the chosen weekday', () => {
  const p = freshPlans();
  assert.strictEqual(L.firstDay(p), 1);                                   // the default week starts on Monday
  assert.strictEqual(L.firstDay(p, 'home'), 1);
  assert.strictEqual(L.setFirstDay(p, 'home', 0), true);                  // Sunday
  assert.strictEqual(L.firstDay(p, 'home'), 0);
  // 2024-01-07 is a Sunday: from there the plan's own order runs Sunday to Saturday
  const ids = ['2024-01-07', '2024-01-08', '2024-01-09', '2024-01-10', '2024-01-11', '2024-01-12', '2024-01-13'].map((d) => L.dayFor(p, d).day.id);
  eq(ids, ['home-mon', 'home-tue', 'home-wed', 'home-thu', 'home-fri', 'home-sat', 'home-sun']);
  // nothing but the weekdays changed
  const q = freshPlans();
  q.programmes.home.days.forEach((d, i) => { d.dow = p.programmes.home.days[i].dow; });
  eq(p, q);
  // any weekday works, and Monday gives the default back exactly
  for (let dow = 0; dow <= 6; dow++) {
    L.setFirstDay(p, 'home', dow);
    eq(p.programmes.home.days.map((d) => d.dow), [0, 1, 2, 3, 4, 5, 6].map((i) => (dow + i) % 7));
  }
  assert.strictEqual(L.setFirstDay(p, 'home', 1), true);
  eq(p, freshPlans());
});
check('setFirstDay: refuses what it cannot do, and changes nothing then', () => {
  const p = freshPlans();
  const before = JSON.stringify(p);
  [7, -1, 1.5, '0', null, undefined, NaN, Infinity].forEach((bad) => assert.strictEqual(L.setFirstDay(p, 'home', bad), false, String(bad)));
  assert.strictEqual(L.setFirstDay(p, 'home', 1), false);                 // already Monday
  assert.strictEqual(L.setFirstDay(p, 'gym', 0), false);                  // a flex programme has no weekdays
  assert.strictEqual(L.firstDay(p, 'gym'), null);
  assert.strictEqual(L.setFirstDay(p, 'nope', 0), false);
  assert.strictEqual(L.setFirstDay(null, 'home', 0), false);
  assert.strictEqual(L.firstDay({}, 'home'), null);
  assert.strictEqual(JSON.stringify(p), before);
});
check('setFirstDay: the week view follows, and a reset keeps the chosen weekday', () => {
  const p = freshPlans();
  eq(L.weekOf([], p, '2024-01-10').days.map((d) => d.planned && d.planned.type), ['skill', 'strength', 'strength', 'mobility', 'skill', 'strength', 'rest']);
  L.setFirstDay(p, 'home', 0);
  // the week view still runs Monday 8 to Sunday 14 January 2024; the sessions in it have moved one day earlier
  eq(L.weekOf([], p, '2024-01-10').days.map((d) => d.planned && d.planned.type), ['strength', 'strength', 'mobility', 'skill', 'strength', 'rest', 'skill']);
  L.swapExercise(p, 'home-mon-3', 'pull-up');                             // a change that a reset undoes
  L.resetProgramme(p, 'home');
  assert.strictEqual(L.firstDay(p, 'home'), 0);
  assert.strictEqual(L.dayFor(p, '2024-01-07').day.id, 'home-mon');
  const fresh = freshPlans();
  L.setFirstDay(fresh, 'home', 0);
  eq(p.programmes.home, fresh.programmes.home);                           // otherwise exactly the default again
  assert.strictEqual(Lib.programme('home').days[0].dow, 1);               // the library itself is untouched
});
check('setFirstDay: a move rewords the two weekday notes of an older stored plan, and nothing else', () => {
  const OLD = { 'home-fri-2': 'Shorter than Monday. Quality only.', 'home-sat-2': 'Try for 1 more rep than Tuesday.' };
  const weekday = /(mon|tues|wednes|thurs|fri|satur|sun)day/i;
  const p = freshPlans();
  // the library itself names no weekday in these notes any more
  Object.keys(OLD).forEach((slot) => assert.ok(!weekday.test(L.findItem(p, slot).item.note), slot));
  // the plan as a device that installed the first release has it stored
  Object.keys(OLD).forEach((slot) => { L.findItem(p, slot).item.note = OLD[slot]; });
  L.findItem(p, 'home-mon-2').item.note = 'My own words about Monday.';
  L.findItem(p, 'gym-2').item.note = OLD['home-fri-2'];                    // another programme is not this week
  const before = clone(p);
  assert.strictEqual(L.setFirstDay(p, 'home', 0), true);
  Object.keys(OLD).forEach((slot) => assert.strictEqual(L.findItem(p, slot).item.note, L.findItem(freshPlans(), slot).item.note, slot));
  assert.strictEqual(L.findItem(p, 'home-mon-2').item.note, 'My own words about Monday.');
  assert.strictEqual(L.findItem(p, 'gym-2').item.note, OLD['home-fri-2']);
  // apart from those two notes and the weekdays the plan is what it was
  Object.keys(OLD).forEach((slot) => { L.findItem(before, slot).item.note = L.findItem(p, slot).item.note; });
  before.programmes.home.days.forEach((d, i) => { d.dow = p.programmes.home.days[i].dow; });
  eq(p, before);
  // a week that does not move keeps its notes: they are right while it starts on Monday
  const q = freshPlans();
  Object.keys(OLD).forEach((slot) => { L.findItem(q, slot).item.note = OLD[slot]; });
  assert.strictEqual(L.setFirstDay(q, 'home', 1), false);
  Object.keys(OLD).forEach((slot) => assert.strictEqual(L.findItem(q, slot).item.note, OLD[slot], slot));
});
check('newSession: a damaged plan cannot ask for more than 20 rows (huge, infinite or unreadable set counts)', () => {
  const mk = (sets) => ({ id: 'd', title: 'T', items: [{ slot: 'd-1', block: 'strength', exerciseId: 'push-up', altExerciseId: null,
    sets, range: [8, 12], unit: 'reps', perSide: false, rest: null, restSec: 60, rir: [1, 2], note: '', optional: false, light: false }] });
  const rows = (sets) => L.newSession({ id: 'x', date: '2024-01-01', programme: { id: 'home' }, day: mk(sets), now: 1 }).items[0].sets.length;
  assert.strictEqual(rows([20, 20]), 20);
  assert.strictEqual(rows([21, 30]), 20);
  assert.strictEqual(rows([30000000, 30000000]), 20);
  assert.strictEqual(rows([1e9, 1e9]), 20);
  assert.strictEqual(rows([Infinity, Infinity]), 1);                       // not a usable number: treated as missing
  assert.strictEqual(rows(['many', 2]), 1);
  assert.strictEqual(rows([-5, 2]), 1);
});
check('moveUpAdvice: singular wording for one set / one rep; sorting tolerates a non-numeric updatedAt', () => {
  const it = (n, top) => ({ exerciseId: 'push-up', target: { sets: [n, n], range: [1, top], unit: 'reps', restSec: null, rir: null, perSide: false }, sets: [] });
  assert.ok(!/1 sets/.test(L.moveUpAdvice(it(1, 1)).text) && !/1 reps/.test(L.moveUpAdvice(it(1, 1)).text));
  const a = it(1, 1); a.sets = [row(1)];
  assert.ok(!/1 reps/.test(L.moveUpAdvice(a).text));
  const ss = [
    { id: 'a', date: '2024-01-01', updatedAt: 'soon', items: [item('pull-up', [row(5)])] },
    { id: 'b', date: '2024-01-01', updatedAt: 7, items: [item('pull-up', [row(6)])] }
  ];
  const h1 = L.history(ss, 'pull-up').map((e) => e.sessionId);
  eq(plain(h1), ['b', 'a']);
});
check('blankSession: a free session', () => {
  const s = L.blankSession({ id: 'x', date: '2024-02-02', now: 9 });
  assert.strictEqual(s.programmeId, null);
  assert.strictEqual(s.dayId, null);
  assert.strictEqual(s.title, 'Extra session');
  eq(plain(s.items), []);
  assert.strictEqual(s.updatedAt, 9);
  assert.strictEqual(s.date, '2024-02-02');
  assert.strictEqual(L.isEmpty(s), true);
});
check('addExercise: appends an item with a target from the default dosage', () => {
  const s = L.blankSession({ id: 'x', date: '2024-02-02', now: 9 });
  const ex = Lib.exercise('tuck-l-sit');
  const it = L.addExercise(s, 'tuck-l-sit');
  assert.strictEqual(s.items[0], it);
  assert.strictEqual(it.slot, null);
  assert.strictEqual(it.exerciseId, 'tuck-l-sit');
  eq(plain(it.target.sets), ex.dosage.sets);
  eq(plain(it.target.range), ex.dosage.range);
  eq(plain(it.target.rir), ex.dosage.rir);
  assert.strictEqual(it.target.unit, ex.unit);
  assert.strictEqual(it.target.perSide, ex.perSide);
  eq(plain(it.sets), [{ value: null, rir: null, done: false }]);
  L.addExercise(s, 'push-up');
  assert.strictEqual(s.items.length, 2);
});
check('addExercise: unknown id gives a null target, a custom exercise object gives a unit-based target', () => {
  const s = L.blankSession({ id: 'x', date: '2024-02-02', now: 9 });
  assert.strictEqual(L.addExercise(s, 'gone').target, null);
  const c = L.addExercise(s, 'c-1', { id: 'c-1', name: 'Mine', unit: 'sec', perSide: true });
  assert.strictEqual(c.target.unit, 'sec');
  assert.strictEqual(c.target.perSide, true);
});

check('sessionFor: latest live session of that date and day; ignores tombstones and other days', () => {
  const a = sess('a', '2024-01-01', [], { dayId: 'home-mon', updatedAt: 100 });
  const b = sess('b', '2024-01-01', [], { dayId: 'home-mon', updatedAt: 300 });
  const c = sess('c', '2024-01-01', [], { dayId: 'home-mon', updatedAt: 900, deleted: true });
  const d = sess('d', '2024-01-01', [], { dayId: 'home-tue', updatedAt: 500 });
  const e = sess('e', '2024-01-02', [], { dayId: 'home-mon', updatedAt: 800 });
  const f = sess('f', '2024-01-01', [], { dayId: null, updatedAt: 50 });
  const all = [a, b, c, d, e, f];
  assert.strictEqual(L.sessionFor(all, '2024-01-01', 'home-mon').id, 'b');
  assert.strictEqual(L.sessionFor(all, '2024-01-01', 'home-tue').id, 'd');
  assert.strictEqual(L.sessionFor(all, '2024-01-01', null).id, 'f');
  assert.strictEqual(L.sessionFor(all, '2024-01-03', 'home-mon'), null);
  assert.strictEqual(L.sessionFor([], '2024-01-01', 'home-mon'), null);
});

check('sessionStats: sets, items, pct, duration for a partly done session', () => {
  const s = sess('s', '2024-01-01', [
    item('pull-up', [row(8), row(8), row(7, null, false)], { target: target([3, 3], [8, 12]) }),   // 2 of 3
    item('dip', [row(10), row(10), row(10), row(10)], { target: target([3, 4], [8, 12]) }),         // 4 done, planned 3
    item('push-up', [row(null, null, false)], { target: target([3, 3], [10, 15]) }),                // 0 of 3
    item('hollow-body-hold', [row(20)], { skipped: true, target: target([3, 3], [20, 30], 'sec') })  // skipped: ignored
  ], { startedAt: 60000, finishedAt: 60000 + 45 * 60000 + 20000 });
  const st = L.sessionStats(s);
  assert.strictEqual(st.setsPlanned, 9);
  assert.strictEqual(st.setsDone, 5);                 // 2 + 3 (capped at planned)
  assert.strictEqual(st.setsLogged, 6);
  assert.strictEqual(st.itemsTotal, 3);
  assert.strictEqual(st.itemsDone, 1);
  assert.strictEqual(st.checksTotal, 0);
  assert.strictEqual(st.checksDone, 0);
  assert.ok(Math.abs(st.pct - 5 / 9) < 1e-9);
  assert.strictEqual(st.durationMin, 45);
});
check('sessionStats: items without a target plan one set per row (at least 1); no duration when unfinished', () => {
  const s = sess('s', '2024-01-01', [item('push-up', [row(10), row(9), row(null, null, false)])]);
  const st = L.sessionStats(s);
  assert.strictEqual(st.setsPlanned, 3);
  assert.strictEqual(st.setsDone, 2);
  assert.strictEqual(st.durationMin, null);
  assert.strictEqual(L.sessionStats(sess('e', '2024-01-01', [item('push-up', [])])).setsPlanned, 1);
});
check('sessionStats: checks for drills and routines when a day is given', () => {
  const p = freshPlans();
  const thu = homeDay(p, 4);                          // warm-up routine, mobility routine, walk drill
  const base = L.newSession({ id: 's', date: '2024-01-04', programme: p.programmes.home, day: thu, now: 1 });
  let st = L.sessionStats(base, thu);
  assert.strictEqual(st.checksTotal, 3);
  assert.strictEqual(st.checksDone, 0);
  assert.strictEqual(st.pct, 0);
  base.checks[thu.items[0].slot] = true;              // whole routine
  base.checks[thu.items[2].slot] = true;              // walk
  st = L.sessionStats(base, thu);
  assert.strictEqual(st.checksDone, 2);
  assert.ok(Math.abs(st.pct - 2 / 3) < 1e-9);
  // a routine is also done when every drill inside is ticked
  const mobItem = thu.items[1];
  for (const d of Lib.routine('mobility').items) base.checks[mobItem.slot + ':' + d.exerciseId] = true;
  st = L.sessionStats(base, thu);
  assert.strictEqual(st.checksDone, 3);
  assert.strictEqual(st.pct, 1);
  // without a day: ticked keys are counted, total is 0
  const nd = L.sessionStats(base);
  assert.strictEqual(nd.checksTotal, 0);
  assert.strictEqual(nd.checksDone, Object.keys(base.checks).length);
});
check('sessionStats: one drill ticked inside a routine does not tick the routine', () => {
  const p = freshPlans();
  const thu = homeDay(p, 4);
  const s = L.newSession({ id: 's', date: '2024-01-04', programme: p.programmes.home, day: thu, now: 1 });
  s.checks[thu.items[0].slot + ':' + Lib.routine('warmup').items[0].exerciseId] = true;
  assert.strictEqual(L.sessionStats(s, thu).checksDone, 0);
});
check('sessionStats: pct reaches 1 for a fully logged day and never exceeds 1', () => {
  const p = freshPlans();
  const wed = homeDay(p, 3);
  const s = L.newSession({ id: 's', date: '2024-01-03', programme: p.programmes.home, day: wed, now: 1 });
  for (const it of s.items) it.sets = Array.from({ length: it.target.sets[1] + 2 }, () => row(it.target.range[0], 2));
  for (const e of L.resolveDay(wed)) if (e.type === 'routine') s.checks[e.item.slot] = true;
  const st = L.sessionStats(s, wed);
  assert.strictEqual(st.pct, 1);
  assert.ok(st.setsLogged > st.setsDone);
  assert.strictEqual(st.itemsDone, st.itemsTotal);
});
check('sessionStats: bad input gives zeros', () => {
  const st = L.sessionStats(null);
  assert.strictEqual(st.pct, 0);
  assert.strictEqual(L.sessionStats({}).setsPlanned, 0);
  assert.strictEqual(L.sessionStats(sess('s', '2024-01-01', [], { startedAt: 5000, finishedAt: 1000 })).durationMin, null);
});

check('isEmpty: only done sets, ticked checks or notes make a session non-empty', () => {
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [item('push-up', [row(null, null, false)])])), true);
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [item('push-up', [row(10)])])), false);
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [], { checks: { 'home-mon-1': true } })), false);
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [], { checks: { 'home-mon-1': false } })), true);
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [], { note: 'felt good' })), false);
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [], { note: '   ' })), true);
  assert.strictEqual(L.isEmpty(sess('s', '2024-01-01', [item('push-up', [], { note: 'sore wrist' })])), false);
  assert.strictEqual(L.isEmpty(null), true);
});

// ---- syncSession
function planSession(plans, dow, extra) {
  const day = homeDay(plans, dow);
  return Object.assign(L.newSession({ id: 's-sync', date: '2024-01-01', programme: plans.programmes.home, day, now: 1000 }), extra || {});
}
const slotList = (s) => s.items.map((i) => i.slot);
const doneRow = () => ({ value: 5, rir: 2, done: true });

check('syncSession: a session already in step is left alone (returns false, nothing changes)', () => {
  const p = freshPlans();
  const s = planSession(p, 1);
  const before = JSON.stringify(s);
  assert.strictEqual(L.syncSession(s, homeDay(p, 1)), false);
  assert.strictEqual(JSON.stringify(s), before);
});
check('syncSession (a): a new plan item is inserted at its plan position with the plan target', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  const added = L.addItem(p, 'home', day.id, 'dip', { sets: 4, range: [6, 10] });   // lands before the cool-down: last work slot
  s.items[0].sets[0] = doneRow();                                                     // existing work is kept as it is
  assert.strictEqual(L.syncSession(s, day), true);
  eq(slotList(s), ['home-mon-2', 'home-mon-3', 'home-mon-4', 'home-mon-5', 'home-mon-6', added.slot]);
  const it = s.items[5];
  assert.strictEqual(it.exerciseId, 'dip');
  eq(plain(it.target), { sets: [4, 4], range: [6, 10], unit: 'reps', restSec: added.restSec, rir: plain(added.rir), perSide: false });
  assert.strictEqual(it.sets.length, 4);
  eq(plain(it.sets[0]), { value: null, rir: null, done: false });
  assert.ok(!it.pain && it.note === '' && !it.skipped);
  assert.strictEqual(s.items[0].sets[0].done, true);
  assert.strictEqual(L.syncSession(s, day), false);                                    // idempotent
});
check('syncSession (a): inserts in the middle, at the start, and into a session with only extras', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  const mid = L.addItem(p, 'home', day.id, 'dip');
  L.moveItem(p, mid.slot, -3);                                  // plan order: 2 3 mid 4 5 6
  const first = L.addItem(p, 'home', day.id, 'push-up');
  L.moveItem(p, first.slot, -day.items.indexOf(first));         // to the very top
  assert.strictEqual(L.syncSession(s, day), true);
  const want = L.resolveDay(day).filter((e) => e.type === 'work').map((e) => e.item.slot);
  eq(slotList(s), want);
  assert.strictEqual(want[0], first.slot);
  // a session holding only an extra item gets the plan items in front of it
  const t = sess('t', '2024-01-01', [item('pull-up', [row(5)])], { dayId: day.id });
  assert.strictEqual(L.syncSession(t, day), true);
  eq(slotList(t), want.concat([null]));
});
check('syncSession (a): extra items keep their place; a drill or routine entry never becomes an item', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  s.items.splice(2, 0, item('pull-up', [row(5)]));                 // extra between plan items
  L.addItem(p, 'home', day.id, 'downward-dog');                    // a drill
  const n = s.items.length;
  assert.strictEqual(L.syncSession(s, day), false);
  assert.strictEqual(s.items.length, n);
  const dip = L.addItem(p, 'home', day.id, 'dip');
  assert.strictEqual(L.syncSession(s, day), true);
  assert.strictEqual(s.items[2].slot, null);
  assert.strictEqual(s.items[s.items.length - 1].slot, dip.slot);
});
check('syncSession (b): an untouched item whose slot left the plan is removed', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  L.removeItem(p, 'home-mon-4');
  assert.strictEqual(L.syncSession(s, day), true);
  assert.ok(!slotList(s).includes('home-mon-4'));
  assert.strictEqual(s.items.length, 4);
});
check('syncSession (b): an item with a done set, a note or a pain flag stays when its slot left the plan', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  s.items[1].sets[0] = doneRow();                        // home-mon-3
  s.items[2].note = 'felt wrist';                        // home-mon-4
  s.items[3].pain = true;                                // home-mon-5
  ['home-mon-3', 'home-mon-4', 'home-mon-5', 'home-mon-6'].forEach((sl) => L.removeItem(p, sl));
  assert.strictEqual(L.syncSession(s, day), true);       // only the untouched home-mon-6 goes
  eq(slotList(s), ['home-mon-2', 'home-mon-3', 'home-mon-4', 'home-mon-5']);
  assert.strictEqual(L.syncSession(s, day), false);
});
check('syncSession (c): a swapped exercise on an untouched item switches exercise, target and rows', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  s.items[2].sets[0].value = 7;                           // typed but not done: still counts as untouched
  L.swapExercise(p, 'home-mon-4', 'wall-walk');
  L.updateItem(p, 'home-mon-4', { sets: [5, 5], range: [10, 20] });
  assert.strictEqual(L.syncSession(s, day), true);
  const it = s.items.find((i) => i.slot === 'home-mon-4');
  assert.strictEqual(it.exerciseId, 'wall-walk');
  const planItem = L.findItem(p, 'home-mon-4').item;
  eq(plain(it.target), { sets: [5, 5], range: [10, 20], unit: planItem.unit, restSec: planItem.restSec, rir: plain(planItem.rir), perSide: planItem.perSide });
  assert.strictEqual(it.sets.length, 5);
  assert.ok(it.sets.every((r) => r.value === null && r.done === false));
});
check('syncSession (c): a swapped exercise is NOT applied to an item that has a done set', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  s.items[2].sets[0] = doneRow();
  const before = JSON.stringify(s.items[2]);
  L.swapExercise(p, 'home-mon-4', 'wall-walk');
  assert.strictEqual(L.syncSession(s, day), false);
  assert.strictEqual(JSON.stringify(s.items[2]), before);
});
check('syncSession: never touches a finished session, another day\'s session or a bad argument', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  L.addItem(p, 'home', day.id, 'dip');
  L.removeItem(p, 'home-mon-4');
  const fin = planSession(p, 1, { finishedAt: 5000 });
  const before = JSON.stringify(fin);
  assert.strictEqual(L.syncSession(fin, day), false);
  assert.strictEqual(JSON.stringify(fin), before);
  const other = planSession(p, 1, { dayId: 'home-tue' });
  assert.strictEqual(L.syncSession(other, day), false);
  const extra = sess('x', '2024-01-01', [item('pull-up', [row(5)])]);               // dayId null
  assert.strictEqual(L.syncSession(extra, day), false);
  assert.strictEqual(L.syncSession(null, day), false);
  assert.strictEqual(L.syncSession(planSession(p, 1), null), false);
  assert.strictEqual(L.syncSession({ deleted: true, id: 'd', dayId: day.id, finishedAt: null, items: [] }, day), false);
});
check('syncSession: items with done sets and extra items survive a full edit of the plan', () => {
  const p = freshPlans();
  const day = homeDay(p, 1);
  const s = planSession(p, 1);
  s.items.forEach((i) => { i.sets[0] = doneRow(); });
  s.items.push(item('pull-up', [row(5)]));
  ['home-mon-2', 'home-mon-3', 'home-mon-4', 'home-mon-5', 'home-mon-6'].forEach((sl) => L.removeItem(p, sl));
  const before = JSON.stringify(s);
  assert.strictEqual(L.syncSession(s, day), false);
  assert.strictEqual(JSON.stringify(s), before);
});

// ====================================================================================== history
const H = [
  sess('s1', '2024-01-01', [item('pull-up', [row(5, 2), row(5, 1), row(4, null, false)]), item('dip', [row(8)])], { updatedAt: 10 }),
  sess('s2', '2024-01-03', [item('pull-up', [row(7, 0), row(6, 2)], { pain: true, note: 'elbow' })], { updatedAt: 20 }),
  sess('s3', '2024-01-03', [item('pull-up', [row(9, 3)])], { updatedAt: 30 }),
  sess('s4', '2024-01-05', [item('pull-up', [row(20, 0)])], { updatedAt: 40, deleted: true }),
  sess('s5', '2024-01-06', [item('pull-up', [row(null, null, false), row(3, null, false)])], { updatedAt: 50 }),
  sess('s6', '2024-01-07', [item('push-up', [row(30)])], { updatedAt: 60 })
];
check('history: newest first, done sets only, other exercises / tombstones / not-done excluded', () => {
  const h = L.history(H, 'pull-up');
  eq(h.map((e) => e.sessionId), ['s3', 's2', 's1']);
  eq(plain(h[2].sets), [{ value: 5, rir: 2 }, { value: 5, rir: 1 }]);
  assert.strictEqual(h[2].best, 5);
  assert.strictEqual(h[2].total, 10);
  assert.strictEqual(h[2].avgRir, 1.5);
  assert.strictEqual(h[1].pain, true);
  assert.strictEqual(h[1].note, 'elbow');
  assert.strictEqual(h[1].best, 7);
  assert.strictEqual(h[1].avgRir, 1);
  assert.strictEqual(h[0].pain, false);
  assert.strictEqual(h[0].date, '2024-01-03');
  eq(L.history(H, 'dip').map((e) => e.sessionId), ['s1']);
  eq(L.history(H, 'nothing'), []);
});
check('history: avgRir is null when no RIR was recorded; the same exercise twice in a session is merged', () => {
  const s = [sess('a', '2024-01-01', [item('push-up', [row(10)]), item('push-up', [row(12)], { note: 'b' })])];
  const h = L.history(s, 'push-up');
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].avgRir, null);
  eq(plain(h[0].sets.map((x) => x.value)), [10, 12]);
  assert.strictEqual(h[0].total, 22);
});
check('lastTime: strictly before the given date', () => {
  assert.strictEqual(L.lastTime(H, 'pull-up', '2024-01-03').sessionId, 's1');
  assert.strictEqual(L.lastTime(H, 'pull-up', '2024-01-04').sessionId, 's3');
  assert.strictEqual(L.lastTime(H, 'pull-up', '2024-01-01'), null);
  assert.strictEqual(L.lastTime(H, 'pull-up', '2024-01-20').sessionId, 's3');
  assert.strictEqual(L.lastTime(H, 'nothing', '2024-01-20'), null);
});
check('best and bests: best single done set, ties keep the earliest, tombstones ignored', () => {
  const b = L.best(H, 'pull-up');
  eq(plain(b), { value: 9, date: '2024-01-03', sessionId: 's3' });
  const tie = [sess('late', '2024-02-01', [item('pull-up', [row(9)])]), sess('early', '2024-01-03', [item('pull-up', [row(9)])])];
  assert.strictEqual(L.best(tie, 'pull-up').sessionId, 'early');
  const all = L.bests(H);
  eq(Object.keys(all).sort(), ['dip', 'pull-up', 'push-up']);
  eq(plain(all.dip), { value: 8, date: '2024-01-01', sessionId: 's1' });
  eq(plain(all['push-up']), { value: 30, date: '2024-01-07', sessionId: 's6' });
  assert.strictEqual(L.best(H, 'nothing'), null);
  eq(L.bests([]), {});
});
check('goalFor: library goal, settings override, null for drills and unknown ids', () => {
  const lib = Lib.EXERCISES.find((e) => typeof e.goal === 'number');
  assert.strictEqual(L.goalFor({}, lib.id), lib.goal);
  assert.strictEqual(L.goalFor({ goals: { [lib.id]: lib.goal + 7 } }, lib.id), lib.goal + 7);
  assert.strictEqual(L.goalFor({ goals: { [lib.id]: 0 } }, lib.id), lib.goal);
  const drill = Lib.EXERCISES.find((e) => e.kind === 'drill');
  assert.strictEqual(L.goalFor({}, drill.id), null);
  assert.strictEqual(L.goalFor({}, 'gone'), null);
  assert.strictEqual(L.goalFor({ goals: { gone: 12 } }, 'gone'), 12);
  assert.strictEqual(L.goalFor(null, lib.id), lib.goal);
});
check('goalProgress: pct, reached, and no goal', () => {
  const g = Lib.exercise('pull-up').goal;
  const mk = (v) => [sess('a', '2024-01-01', [item('pull-up', [row(v)])])];
  let r = L.goalProgress(mk(Math.floor(g / 2)), {}, 'pull-up');
  assert.strictEqual(r.goal, g);
  assert.strictEqual(r.best, Math.floor(g / 2));
  assert.ok(Math.abs(r.pct - Math.floor(g / 2) / g) < 1e-9);
  assert.strictEqual(r.reached, false);
  r = L.goalProgress(mk(g + 3), {}, 'pull-up');
  assert.strictEqual(r.pct, 1);
  assert.strictEqual(r.reached, true);
  r = L.goalProgress([], {}, 'pull-up');
  eq(plain(r), { goal: g, best: null, pct: 0, reached: false });
  r = L.goalProgress(mk(5), { goals: { 'pull-up': 5 } }, 'pull-up');
  assert.strictEqual(r.reached, true);
  r = L.goalProgress([sess('a', '2024-01-01', [item('gone', [row(5)])])], {}, 'gone');
  eq(plain(r), { goal: null, best: 5, pct: 0, reached: false });
});

// ====================================================================================== progression
const withNext = Lib.EXERCISES.find((e) => e.next && e.unit === 'reps');
const noNext = Lib.EXERCISES.find((e) => !e.next && e.prev && e.unit === 'reps');
const holdWithNext = Lib.EXERCISES.find((e) => e.next && e.unit === 'sec' && e.category === 'skill');

check('moveUpAdvice: all sets at the top with a next variation -> ready, nextId from the library', () => {
  const it = item(withNext.id, [row(12), row(12), row(13)], { target: target([3, 3], [8, 12]) });
  const a = L.moveUpAdvice(it);
  assert.strictEqual(a.ready, true);
  assert.strictEqual(a.nextId, withNext.next);
  assert.ok(a.title && a.text.indexOf(Lib.exercise(withNext.next).name) >= 0);
});
check('moveUpAdvice: one set short of the top -> not ready, says so', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(12), row(11), row(12)], { target: target([3, 3], [8, 12]) }));
  assert.strictEqual(a.ready, false);
  assert.strictEqual(a.nextId, null);
  assert.ok(/one set/i.test(a.text));
  assert.ok(a.text.indexOf('12') >= 0);
});
check('moveUpAdvice: several sets short mentions how many', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(9), row(10), row(12)], { target: target([3, 3], [8, 12]) }));
  assert.strictEqual(a.ready, false);
  assert.ok(/2 sets/.test(a.text));
});
check('moveUpAdvice: fewer done sets than planned -> not ready, even when every set is at the top', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(12), row(12), row(12, null, false)], { target: target([3, 3], [8, 12]) }));
  assert.strictEqual(a.ready, false);
  assert.ok(/3 sets/.test(a.text) && /2/.test(a.text));
});
check('moveUpAdvice: more done sets than the minimum is fine; sets that are not done are ignored', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(12), row(12), row(12), row(5, null, false)], { target: target([3, 4], [8, 12]) }));
  assert.strictEqual(a.ready, true);
});
check('moveUpAdvice: a pain flag blocks it', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(12), row(12), row(12)], { pain: true, target: target([3, 3], [8, 12]) }));
  assert.strictEqual(a.ready, false);
  assert.strictEqual(a.nextId, null);
  assert.ok(/pain/i.test(a.text));
});
check('moveUpAdvice: no target -> not ready, does not throw', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(12), row(12), row(12)]));
  assert.strictEqual(a.ready, false);
  assert.ok(a.text.length > 0);
});
check('moveUpAdvice: a done set without a value does not count as reaching the top', () => {
  const a = L.moveUpAdvice(item(withNext.id, [row(12), row(12), row(null)], { target: target([3, 3], [8, 12]) }));
  assert.strictEqual(a.ready, false);
});
check('moveUpAdvice: ready with no next variation -> nextId null, suggests a set or slower tempo / longer hold', () => {
  const a = L.moveUpAdvice(item(noNext.id, [row(15), row(15), row(15)], { target: target([3, 3], [10, 15]) }));
  assert.strictEqual(a.ready, true);
  assert.strictEqual(a.nextId, null);
  assert.ok(/add a set/i.test(a.text) && /tempo/i.test(a.text));
  const b = L.moveUpAdvice(item('gone-custom', [row(15), row(15), row(15)], { target: target([3, 3], [10, 15]) }));
  assert.strictEqual(b.ready, true);
  assert.strictEqual(b.nextId, null);
  const hold = L.moveUpAdvice(item('gone-custom', [row(30), row(30)], { target: target([2, 2], [20, 30], 'sec') }));
  assert.ok(/seconds/.test(hold.text));
});
check('moveUpAdvice: a hold in seconds names seconds and its next step', () => {
  const a = L.moveUpAdvice(item(holdWithNext.id, [row(30), row(30), row(30)], { target: target([3, 3], [20, 30], 'sec') }));
  assert.strictEqual(a.ready, true);
  assert.strictEqual(a.nextId, holdWithNext.next);
  assert.ok(/30 seconds/.test(a.text));
});
check('moveUpAdvice: null / junk items never throw', () => {
  for (const bad of [null, undefined, 5, {}, { target: {}, sets: null }, { target: { sets: [3, 3], range: [1, 2] }, sets: [null, 5, { done: true }] }]) {
    const a = L.moveUpAdvice(bad);
    assert.strictEqual(a.ready, false);
  }
});

check('backOffAdvice: only when pain is flagged; gives the easier variation when there is one', () => {
  const withPrev = Lib.EXERCISES.find((e) => e.prev);
  const a = L.backOffAdvice(item(withPrev.id, [row(5)], { pain: true }));
  assert.strictEqual(a.suggest, true);
  assert.strictEqual(a.prevId, withPrev.prev);
  assert.ok(a.text.indexOf(Lib.exercise(withPrev.prev).name) >= 0);
  assert.ok(/next day/i.test(a.text));
  assert.ok(a.text.indexOf(Lib.RULES.goldenRule) >= 0, 'quotes the golden rule verbatim');
  assert.ok(!/stop it for today/i.test(a.text) && !/advice below/i.test(L.moveUpAdvice(item(withPrev.id, [row(5)], { pain: true })).text));
  const first = Lib.EXERCISES.find((e) => !e.prev);
  const b = L.backOffAdvice(item(first.id, [row(5)], { pain: true }));
  assert.strictEqual(b.suggest, true);
  assert.strictEqual(b.prevId, null);
  assert.ok(b.title && b.text);
  const c = L.backOffAdvice(item(withPrev.id, [row(5)]));
  eq(plain(c), { suggest: false, prevId: null, title: '', text: '' });
  assert.strictEqual(L.backOffAdvice(null).suggest, false);
});

check('effortNote: RIR 0 on a skill or hold warns; RIR 0 on ordinary reps does not', () => {
  const skill = Lib.EXERCISES.find((e) => e.category === 'skill');
  assert.ok(/failure/.test(L.effortNote(item(skill.id, [row(10, 0), row(10, 2)]))));
  const hold = Lib.EXERCISES.find((e) => e.unit === 'sec' && e.category !== 'skill');
  assert.ok(L.effortNote(item(hold.id, [row(20, 0)])));
  const reps = Lib.EXERCISES.find((e) => e.unit === 'reps' && e.category !== 'skill' && e.kind === 'work');
  assert.strictEqual(L.effortNote(item(reps.id, [row(10, 0), row(10, 0)], { target: target([3, 3], [8, 12], 'reps', [1, 2]) })), null);
});
check('effortNote: every set far easier than the target RIR gets a nudge; one hard set or no target does not', () => {
  const reps = Lib.EXERCISES.find((e) => e.unit === 'reps' && e.kind === 'work');
  const t = target([3, 3], [8, 12], 'reps', [1, 2]);
  assert.ok(/easier/.test(L.effortNote(item(reps.id, [row(12, 4), row(12, 4), row(12, 4)], { target: t }))));
  assert.strictEqual(L.effortNote(item(reps.id, [row(12, 4), row(12, 2), row(12, 4)], { target: t })), null);
  assert.strictEqual(L.effortNote(item(reps.id, [row(12, 4)], { target: t })), null);          // a single set is not a pattern
  assert.strictEqual(L.effortNote(item(reps.id, [row(12, 4), row(12, 4)])), null);             // no target
  assert.strictEqual(L.effortNote(item(reps.id, [row(12), row(12)], { target: t })), null);    // no RIR logged
  assert.strictEqual(L.effortNote(item(reps.id, [row(12, 4, false), row(12, 4, false)], { target: t })), null);
  assert.strictEqual(L.effortNote(null), null);
});

check('placement: all no -> 0; all yes -> last question yes; stops at the first no', () => {
  for (const p of Lib.PATHS) {
    const n = p.placement.length;
    assert.strictEqual(L.placement(p, new Array(n).fill(false)), 0, p.id);
    assert.strictEqual(L.placement(p, []), 0, p.id);
    assert.strictEqual(L.placement(p, new Array(n).fill(true)), p.placement[n - 1].yes, p.id);
    for (let k = 0; k < n; k++) {
      const ans = new Array(n).fill(true);
      ans[k] = false;
      const want = k === 0 ? 0 : p.placement[k - 1].yes;
      assert.strictEqual(L.placement(p, ans), want, p.id + ' first no at ' + k);
    }
  }
});
check('placement: a yes after a no is ignored; partial answers; result is a valid step', () => {
  const p = Lib.path('hspu');
  assert.strictEqual(L.placement(p, [true, false, true, true]), p.placement[0].yes);
  assert.strictEqual(L.placement(p, [true, true]), p.placement[1].yes);
  for (const q of Lib.PATHS) {
    const idx = L.placement(q, q.placement.map(() => true));
    assert.ok(idx >= 0 && idx < q.steps.length);
  }
  assert.strictEqual(L.placement(null, [true]), 0);
  assert.strictEqual(L.placement(p, ['yes', 'yes']), 0);        // only real booleans count
});

check('pathStatus: bests, goals, reached and exactly one current step', () => {
  const p = Lib.path('lsit');
  const s0 = p.steps[0].exerciseId, s1 = p.steps[1].exerciseId;
  const g0 = Lib.exercise(s0).goal;
  const sessions = [sess('a', '2024-01-01', [item(s0, [row(g0 + 1)]), item(s1, [row(2)])])];
  const st = L.pathStatus(p, sessions, {});
  assert.strictEqual(st.level, null);
  assert.strictEqual(st.steps.length, p.steps.length);
  assert.strictEqual(st.steps[0].exerciseId, s0);
  assert.strictEqual(st.steps[0].best, g0 + 1);
  assert.strictEqual(st.steps[0].goal, g0);
  assert.strictEqual(st.steps[0].reached, true);
  assert.strictEqual(st.steps[1].best, 2);
  assert.strictEqual(st.steps[1].reached, false);
  assert.strictEqual(st.steps[2].best, null);
  eq(st.steps.map((s) => s.current), p.steps.map((s, i) => i === 1));
});
check('pathStatus: the level from settings is the starting point; goal overrides count', () => {
  const p = Lib.path('lsit');
  const st = L.pathStatus(p, [], { pathLevels: { lsit: 2 } });
  assert.strictEqual(st.level, 2);
  eq(st.steps.map((s) => s.current), p.steps.map((s, i) => i === 2));
  const s0 = p.steps[0].exerciseId;
  const st2 = L.pathStatus(p, [sess('a', '2024-01-01', [item(s0, [row(3)])])], { goals: { [s0]: 3 } });
  assert.strictEqual(st2.steps[0].reached, true);
  assert.strictEqual(st2.steps[0].goal, 3);
  assert.strictEqual(st2.steps[1].current, true);
});
check('pathStatus: when every step is reached the last one is current; a bad path gives no steps', () => {
  const p = Lib.path('pistol');
  const sessions = [sess('a', '2024-01-01', p.steps.map((s) => item(s.exerciseId, [row(1000)])))];
  const st = L.pathStatus(p, sessions, {});
  assert.ok(st.steps.every((s) => s.reached));
  eq(st.steps.map((s) => s.current), p.steps.map((s, i) => i === p.steps.length - 1));
  eq(plain(L.pathStatus(null, [], {})), { level: null, steps: [] });
});

// ====================================================================================== calendar
check('date helpers: addDays, mondayOf, dowOf, daysBetween across month, year and DST boundaries', () => {
  assert.strictEqual(L.addDays('2024-01-31', 1), '2024-02-01');
  assert.strictEqual(L.addDays('2024-02-28', 1), '2024-02-29');
  assert.strictEqual(L.addDays('2023-12-31', 1), '2024-01-01');
  assert.strictEqual(L.addDays('2024-03-10', -1), '2024-03-09');
  assert.strictEqual(L.addDays('2024-01-01', -1), '2023-12-31');
  assert.strictEqual(L.dowOf('2024-01-01'), 1);
  assert.strictEqual(L.dowOf('2023-10-01'), 0);
  assert.strictEqual(L.mondayOf('2024-01-07'), '2024-01-01');
  assert.strictEqual(L.mondayOf('2024-01-01'), '2024-01-01');
  assert.strictEqual(L.mondayOf('2024-01-03'), '2024-01-01');
  assert.strictEqual(L.daysBetween('2024-03-09', '2024-03-12'), 3);       // across a US DST change
  assert.strictEqual(L.daysBetween('2024-10-26', '2024-10-28'), 2);       // across a EU DST change
  assert.strictEqual(L.mondayOf('nonsense'), null);
  assert.strictEqual(L.addDays('2024-02-30', 1), null);
});

// A week (Mon 2024-01-01 .. Sun 2024-01-07) on the home programme, viewed on Thursday 2024-01-04.
function weekFixture() {
  const p = freshPlans();
  const mon = homeDay(p, 1), tue = homeDay(p, 2);
  const monS = L.newSession({ id: 'mon', date: '2024-01-01', programme: p.programmes.home, day: mon, now: 1 });
  monS.items[0].sets = [row(20)];
  monS.finishedAt = 3600000;                                           // finished -> done
  const tueS = L.newSession({ id: 'tue', date: '2024-01-02', programme: p.programmes.home, day: tue, now: 1 });
  tueS.items[0].sets = [row(5)];                                       // a little logged, not finished -> partial
  return { p, sessions: [monS, tueS], mon, tue };
}
check('weekOf: statuses for done, partial, missed, upcoming and rest days', () => {
  const { p, sessions } = weekFixture();
  const w = L.weekOf(sessions, p, '2024-01-04');
  assert.strictEqual(w.start, '2024-01-01');
  eq(w.days.map((d) => d.date), ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-06', '2024-01-07']);
  eq(w.days.map((d) => d.dow), [1, 2, 3, 4, 5, 6, 0]);
  eq(w.days.map((d) => d.status), ['done', 'partial', 'missed', 'planned', 'planned', 'planned', 'rest']);
  eq(w.days.map((d) => d.isToday), [false, false, false, true, false, false, false]);
  eq(plain(w.days[0].sessionIds), ['mon']);
  eq(plain(w.days[2].sessionIds), []);
  eq(plain(w.days[0].planned), { title: homeDay(p, 1).title, type: 'skill' });
  eq(plain(w.days[6].planned), { title: homeDay(p, 0).title, type: 'rest' });
  assert.strictEqual(w.done, 1);
  assert.strictEqual(w.planned, 6);
});
check('weekOf: a session that reaches 80% of its day counts as done even when not finished', () => {
  const { p, tue } = weekFixture();
  const s = L.newSession({ id: 'tue', date: '2024-01-02', programme: p.programmes.home, day: tue, now: 1 });
  for (const it of s.items) it.sets = Array.from({ length: it.target.sets[0] }, () => row(it.target.range[0]));
  for (const e of L.resolveDay(tue)) if (e.type === 'routine') s.checks[e.item.slot] = true;
  assert.strictEqual(L.weekOf([s], p, '2024-01-04').days[1].status, 'done');
});
check('weekOf: after the week was moved an unfinished session is still measured against its own plan day', () => {
  const { p, tue } = weekFixture();
  const full = L.newSession({ id: 'tue', date: '2024-01-02', programme: p.programmes.home, day: tue, now: 1 });
  for (const it of full.items) it.sets = Array.from({ length: it.target.sets[0] }, () => row(it.target.range[0]));
  for (const e of L.resolveDay(tue)) if (e.type === 'routine') full.checks[e.item.slot] = true;
  const little = L.newSession({ id: 'mon', date: '2024-01-01', programme: p.programmes.home, day: homeDay(p, 1), now: 1 });
  little.items[0].sets = [row(20)];                                    // one set of many
  eq(L.weekOf([full, little], p, '2024-01-04').days.slice(0, 2).map((d) => d.status), ['partial', 'done']);
  L.setFirstDay(p, 'home', 0);                                         // every date now has another plan day
  assert.notStrictEqual(L.dayFor(p, '2024-01-02').day.id, full.dayId);
  assert.notStrictEqual(L.dayFor(p, '2024-01-02').day.type, 'rest');   // (not "done" simply because it is a rest day)
  eq(L.weekOf([full, little], p, '2024-01-04').days.slice(0, 2).map((d) => d.status), ['partial', 'done']);
  // a session of the other programme is measured against its own day too
  const gym = L.newSession({ id: 'gym', date: '2024-01-03', programme: p.programmes.gym, day: p.programmes.gym.days[0], now: 1 });
  for (const it of gym.items) it.sets = Array.from({ length: it.target.sets[0] }, () => row(it.target.range[0]));
  for (const e of L.resolveDay(p.programmes.gym.days[0])) if (e.type === 'routine') gym.checks[e.item.slot] = true;
  assert.strictEqual(L.weekOf([gym], p, '2024-01-04').days[2].status, 'done');
  // nothing to measure against once the plan day is gone
  full.dayId = 'gone';
  assert.strictEqual(L.weekOf([full], p, '2024-01-04').days[1].status, 'partial');
});
check('weekOf: today without a session is "planned"; on Sunday (today) a rest day with nothing is "rest", the rest of the week is settled', () => {
  const { p, sessions } = weekFixture();
  const w = L.weekOf(sessions, p, '2024-01-07');
  eq(w.days.map((d) => d.status), ['done', 'partial', 'missed', 'missed', 'missed', 'missed', 'rest']);
  assert.strictEqual(w.days[6].isToday, true);
});
check('weekOf: any session on a rest day is "done"; a free session on a planned day is "partial" unless finished', () => {
  const { p } = weekFixture();
  const sun = sess('sun', '2024-01-07', [item('push-up', [row(10)])]);
  const wed = sess('wed', '2024-01-03', [item('push-up', [row(10)])]);
  let w = L.weekOf([sun, wed], p, '2024-01-04');
  assert.strictEqual(w.days[6].status, 'done');
  assert.strictEqual(w.days[2].status, 'partial');
  wed.finishedAt = 5;
  w = L.weekOf([sun, wed], p, '2024-01-04');
  assert.strictEqual(w.days[2].status, 'done');
});
check('weekOf: empty sessions and tombstones do not count; two sessions on one day are both listed', () => {
  const { p } = weekFixture();
  const empty = L.newSession({ id: 'e', date: '2024-01-03', programme: p.programmes.home, day: homeDay(p, 3), now: 1 });
  const dead = sess('d', '2024-01-03', [item('push-up', [row(10)])], { deleted: true });
  let w = L.weekOf([empty, dead], p, '2024-01-04');
  assert.strictEqual(w.days[2].status, 'missed');
  eq(plain(w.days[2].sessionIds), []);
  const a = sess('a', '2024-01-03', [item('push-up', [row(10)])]), b = sess('b', '2024-01-03', [item('dip', [row(10)])]);
  w = L.weekOf([a, b], p, '2024-01-04');
  eq(plain(w.days[2].sessionIds), ['a', 'b']);
});
check('weekOf: opts.since keeps earlier days from showing "missed"', () => {
  const { p } = weekFixture();
  const w = L.weekOf([], p, '2024-01-07', { since: '2024-01-04' });
  eq(w.days.map((d) => d.status), ['none', 'none', 'none', 'missed', 'missed', 'missed', 'rest']);
});
check('weekOf: the week of any day in it starts on Monday (Sunday belongs to the week before)', () => {
  const p = freshPlans();
  assert.strictEqual(L.weekOf([], p, '2024-01-07').start, '2024-01-01');
  assert.strictEqual(L.weekOf([], p, '2024-01-08').start, '2024-01-08');
  assert.strictEqual(L.weekOf([], p, '2024-01-01').days[0].isToday, true);
});
check('weekOf: flex programme has no planned days; sessions are "done", everything else "none"', () => {
  const p = freshPlans();
  p.active = 'gym';
  const s = sess('g', '2024-01-02', [item('push-up', [row(10)])]);
  const w = L.weekOf([s], p, '2024-01-04');
  eq(w.days.map((d) => d.planned), new Array(7).fill(null));
  eq(w.days.map((d) => d.status), ['none', 'done', 'none', 'none', 'none', 'none', 'none']);
  assert.strictEqual(w.done, 1);
  assert.strictEqual(w.planned, p.programmes.gym.perWeek[0]);
});

check('month: a month that starts on a Sunday (Oct 2023) opens with the previous Monday', () => {
  const m = L.month([], 2023, 9);
  assert.strictEqual(m[0][0].date, '2023-09-25');
  assert.strictEqual(m[0][6].date, '2023-10-01');
  eq(m[0].map((d) => d.inMonth), [false, false, false, false, false, false, true]);
  assert.strictEqual(m.length, 6);
  assert.strictEqual(m[5][6].date, '2023-11-05');   // the last week runs into November
  eq(m[5].map((d) => d.inMonth), [true, true, false, false, false, false, false]);
  eq(m[4].map((d) => d.date), ['2023-10-23', '2023-10-24', '2023-10-25', '2023-10-26', '2023-10-27', '2023-10-28', '2023-10-29']);
  assert.strictEqual(m[5][0].date, '2023-10-30');
  assert.strictEqual(m[5][0].inMonth, true);
});
check('month: a month starting on Monday and ending on Sunday is exactly four weeks (Feb 2021)', () => {
  const m = L.month([], 2021, 1);
  assert.strictEqual(m.length, 4);
  assert.strictEqual(m[0][0].date, '2021-02-01');
  assert.strictEqual(m[3][6].date, '2021-02-28');
  assert.ok(m.every((w) => w.length === 7 && w.every((d) => d.inMonth)));
});
check('month: leap February, year boundaries, and every week starts on a Monday', () => {
  const feb = L.month([], 2024, 1);
  assert.ok(feb.flat().some((d) => d.date === '2024-02-29' && d.inMonth));
  assert.strictEqual(feb.flat().filter((d) => d.inMonth).length, 29);
  const dec = L.month([], 2023, 11);
  assert.strictEqual(dec[dec.length - 1][6].date, '2023-12-31');          // Sunday: no spill into January
  assert.strictEqual(L.month([], 2023, 10).slice(-1)[0][6].date, '2023-12-03');
  assert.strictEqual(L.month([], 2024, 11).slice(-1)[0][6].date, '2025-01-05');     // December spills into January
  const jan = L.month([], 2024, 0);
  assert.strictEqual(jan[0][0].date, '2024-01-01');
  for (const w of [...feb, ...dec, ...jan]) assert.strictEqual(L.dowOf(w[0].date), 1);
});
check('month: counts sessions per day, skipping empty ones and tombstones', () => {
  const ss = [sess('a', '2024-01-03', [item('push-up', [row(10)])]), sess('b', '2024-01-03', [item('dip', [row(10)])]),
    sess('c', '2024-01-03', [item('dip', [row(10)])], { deleted: true }), sess('d', '2024-01-03', []),
    sess('e', '2024-02-01', [item('dip', [row(10)])])];
  const m = L.month(ss, 2024, 0);
  const cell = (d) => m.flat().find((c) => c.date === d);
  assert.strictEqual(cell('2024-01-03').count, 2);
  assert.strictEqual(cell('2024-01-04').count, 0);
  assert.strictEqual(cell('2024-02-01').count, 1);               // visible as an out-of-month trailing day
  assert.strictEqual(cell('2024-02-01').inMonth, false);
});

function mk(date, id) { return sess(id || 's-' + date, date, [item('push-up', [row(10)])]); }
check('consistency: thisWeek, last7, last28 and total', () => {
  // today = Thursday 2024-01-04
  const ss = [mk('2024-01-01'), mk('2024-01-03'), mk('2023-12-31'), mk('2023-12-28'), mk('2023-12-08'), mk('2023-12-07'), mk('2024-01-04', 'x2')];
  const c = L.consistency(ss, '2024-01-04');
  assert.strictEqual(c.thisWeek, 3);              // 1st, 3rd, 4th
  assert.strictEqual(c.last7, 4);                 // 29th..4th: 31st, 1st, 3rd, 4th (28th is 7 days back, out)
  assert.strictEqual(c.last28, 6);                // 8th Dec is exactly 27 days back (in), 7th is 28 back (out)
  assert.strictEqual(c.total, 7);
});
check('consistency: tombstones and empty sessions are ignored; no sessions gives zeros', () => {
  const ss = [sess('d', '2024-01-02', [item('push-up', [row(10)])], { deleted: true }), sess('e', '2024-01-02', [])];
  eq(plain(L.consistency(ss, '2024-01-04')), { thisWeek: 0, last7: 0, last28: 0, weeksInARow: 0, total: 0 });
  eq(plain(L.consistency([], '2024-01-04')), { thisWeek: 0, last7: 0, last28: 0, weeksInARow: 0, total: 0 });
});
check('consistency: weeksInARow counts weeks with 2+ sessions back from this week', () => {
  const ss = [mk('2024-01-01'), mk('2024-01-03'),                       // this week: 2
    mk('2023-12-26'), mk('2023-12-29'),                                 // last week: 2
    mk('2023-12-18'), mk('2023-12-20'), mk('2023-12-22')];              // the week before: 3
  assert.strictEqual(L.consistency(ss, '2024-01-04').weeksInARow, 3);
});
check('consistency: a week in progress does not break the run, but a gap does', () => {
  const lastTwo = [mk('2023-12-26'), mk('2023-12-29'), mk('2023-12-18'), mk('2023-12-20')];
  assert.strictEqual(L.consistency(lastTwo, '2024-01-04').weeksInARow, 2);               // this week has 0
  assert.strictEqual(L.consistency(lastTwo.concat([mk('2024-01-02')]), '2024-01-04').weeksInARow, 2);   // this week has 1
  const gap = [mk('2024-01-01'), mk('2024-01-02'), mk('2023-12-26'), mk('2023-12-12'), mk('2023-12-13')];
  assert.strictEqual(L.consistency(gap, '2024-01-04').weeksInARow, 1);                   // last week has only 1
  assert.strictEqual(L.consistency([mk('2023-12-12'), mk('2023-12-13')], '2024-01-04').weeksInARow, 0);
});
check('consistency: Sunday belongs to the week that started on the Monday before it', () => {
  const ss = [mk('2024-01-06'), mk('2024-01-07'), mk('2024-01-08')];
  assert.strictEqual(L.consistency(ss, '2024-01-07').thisWeek, 2);
  assert.strictEqual(L.consistency(ss, '2024-01-07').weeksInARow, 1);
  assert.strictEqual(L.consistency(ss, '2024-01-08').thisWeek, 1);
});

check('weekNumber: 1 on the start date, rolls over every 7 days, null when unset or in the future', () => {
  const s = { startedOn: '2024-01-01' };
  assert.strictEqual(L.weekNumber(s, '2024-01-01'), 1);
  assert.strictEqual(L.weekNumber(s, '2024-01-07'), 1);
  assert.strictEqual(L.weekNumber(s, '2024-01-08'), 2);
  assert.strictEqual(L.weekNumber(s, '2024-03-10'), 10);
  assert.strictEqual(L.weekNumber({ startedOn: '2023-12-31' }, '2024-01-01'), 1);
  assert.strictEqual(L.weekNumber({ startedOn: null }, '2024-01-01'), null);
  assert.strictEqual(L.weekNumber({}, '2024-01-01'), null);
  assert.strictEqual(L.weekNumber(null, '2024-01-01'), null);
  assert.strictEqual(L.weekNumber({ startedOn: '2024-02-01' }, '2024-01-31'), null);
  assert.strictEqual(L.weekNumber({ startedOn: 'junk' }, '2024-01-31'), null);
});

// ====================================================================================== robustness
check('nothing throws on malformed sessions', () => {
  const junk = [
    null, undefined, 7, 'x', [], {}, { deleted: true },
    { id: 'a', date: 'not-a-date', items: [item('pull-up', [row(5)])] },
    { id: 'b', date: '2024-01-01' },
    { id: 'c', date: '2024-01-01', items: 'nope', checks: 'nope' },
    { id: 'd', date: '2024-01-01', items: [null, 5, {}, { exerciseId: 'pull-up' }, { exerciseId: 'pull-up', sets: 'x' },
      { exerciseId: 'pull-up', sets: [null, 3, { done: true }, { done: true, value: 'x' }, { done: true, value: NaN }, { done: true, value: -2 }] }] },
    { id: 'e', date: '2024-01-01', items: [item('deleted-custom-exercise', [row(5, 2)], { target: { sets: 'x' } })], checks: { a: true } },
    { id: 'f', date: '2024-01-01', updatedAt: 'soon', dayId: 5, items: [item('pull-up', [row(5)], { target: target([3, 3], [8, 12]) })] }
  ];
  const p = freshPlans();
  const calls = [
    () => L.history(junk, 'pull-up'), () => L.lastTime(junk, 'pull-up', '2024-01-02'), () => L.best(junk, 'pull-up'),
    () => L.bests(junk), () => L.goalProgress(junk, null, 'pull-up'), () => L.pathStatus(Lib.path('hspu'), junk, null),
    () => L.weekOf(junk, p, '2024-01-03'), () => L.month(junk, 2024, 0), () => L.consistency(junk, '2024-01-03'),
    () => L.sessionFor(junk, '2024-01-01', null), () => L.sessionFor(null, '2024-01-01', null),
    () => junk.forEach((s) => { L.isEmpty(s); L.sessionStats(s); L.sessionStats(s, homeDay(p, 1)); }),
    () => junk.forEach((s) => s && s.items && Array.isArray(s.items) && s.items.forEach((i) => {
      L.moveUpAdvice(i); L.backOffAdvice(i); L.effortNote(i);
    })),
    () => L.history('nope', 'pull-up'), () => L.bests(null), () => L.month(null, 2024, 0),
    () => L.weekOf(null, null, '2024-01-03'), () => L.weekOf([], p, 'garbage'), () => L.consistency([], 'garbage'),
    () => L.resolveDay(undefined), () => L.resolveDay({ items: [null, 5, {}] }),
    () => L.findItem(null, 'x'), () => L.removeItem(null, 'x'), () => L.updateItem(null, 'x', {}), () => L.moveItem(null, 'x', 1),
    () => L.addItem(null, 'home', 'home-mon', 'push-up'), () => L.swapExercise(null, 'x', 'push-up'),
    () => L.newSession({}), () => L.newSession(), () => L.blankSession()
  ];
  for (const c of calls) c();
});
check('malformed sessions give sensible results, not just no exception', () => {
  const junk = [
    { id: 'a', date: 'not-a-date', items: [item('pull-up', [row(5)])] },
    { id: 'd', date: '2024-01-01', items: [{ exerciseId: 'pull-up', sets: [null, { done: true }, { done: true, value: 'x' }, { done: true, value: -2 }, row(6)] }] },
    { id: 'z', date: '2024-01-01', items: [item('deleted-custom-exercise', [row(5, 2)])] }
  ];
  eq(L.history(junk, 'pull-up').map((h) => h.sessionId), ['d']);
  assert.strictEqual(L.best(junk, 'pull-up').value, 6);
  assert.strictEqual(L.best(junk, 'deleted-custom-exercise').value, 5);
  assert.strictEqual(L.consistency(junk, '2024-01-03').total, 2);          // the bad date is not counted
});
check('functions never modify the sessions or the library they read', () => {
  const libBefore = JSON.stringify([Lib.EXERCISES, Lib.PATHS, Lib.PROGRAMMES, Lib.ROUTINES]);
  const ss = clone(H);
  const before = JSON.stringify(ss);
  const p = freshPlans();
  L.history(ss, 'pull-up'); L.bests(ss); L.best(ss, 'pull-up'); L.lastTime(ss, 'pull-up', '2024-01-04');
  L.weekOf(ss, p, '2024-01-04'); L.month(ss, 2024, 0); L.consistency(ss, '2024-01-04');
  L.sessionStats(ss[0]); L.moveUpAdvice(ss[0].items[0]); L.pathStatus(Lib.path('lsit'), ss, {}); L.sessionFor(ss, '2024-01-03', null);
  assert.strictEqual(JSON.stringify(ss), before);
  L.swapExercise(p, 'home-mon-3', 'pull-up', { allMatching: true });
  L.addItem(p, 'home', 'home-mon', 'dip');
  L.moveItem(p, 'home-mon-2', 1);
  L.removeItem(p, 'home-tue-2');
  L.updateItem(p, 'home-wed-2', { sets: [9, 9] });
  L.resetProgramme(p, 'gym');
  L.setFirstDay(p, 'home', 0);
  L.resetProgramme(p, 'home');
  assert.strictEqual(JSON.stringify([Lib.EXERCISES, Lib.PATHS, Lib.PROGRAMMES, Lib.ROUTINES]), libBefore);
});

console.log('\n' + (passed + failed) + ' checks, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
