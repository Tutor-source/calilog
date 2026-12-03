/*
 * tools/check-plan.js - adding an exercise to the plan, and Undo of plan changes, in a real (headless) browser.
 * A tools/browser.js --eval script; returns { pass, total, fails, results }.
 *
 * Run (phone, then desktop; --strict also fails the run on any console error):
 *   node tools/browser.js index.html --strict --eval tools/check-plan.js
 *   node tools/browser.js index.html --strict --w 1280 --h 800 --eval tools/check-plan.js
 * Every run uses a throw-away browser profile (empty storage). The store's clock (CaliStore._hooks.now) is set by the
 * script, so "today" is Wednesday 2 December 2026 (the push day of the default Home week) whenever this runs.
 *
 * Covers: an exercise added to the plan from the Library or from a skill path gets a slot name that carries the tag
 * of that exercise (so the user's other device cannot give the same name to ANOTHER exercise it adds to that day,
 * and gives the same name to the same exercise); Undo of "Add to my plan"
 * (Library, Skills), of "Remove from my plan" and of a swap (Today) puts back only what that action changed: a change
 * that arrived from the other device after the action and before Undo is still there afterwards, and the exercise is
 * back where it was.
 */
const R = {};
const A = window.CaliApp, GS = window.CaliStore, GL = window.CaliLogic;
const ok = (k, cond, info) => { R[k] = cond ? 'PASS' : 'FAIL' + (info !== undefined ? ' ' + JSON.stringify(info) : ''); };
const todayScr = '.screen[data-screen="today"]';
const topSheet = () => { const l = $$('.sheet-layer:not(.is-closing)'); return l[l.length - 1] || null; };
await waitFor('[data-shell=tab].is-active', 5000);

let clock = new Date(2026, 11, 2, 9, 0, 0).getTime();
GS._hooks.now = () => clock;
const later = () => { clock += 60000; };
ok('clock_set', A.today() === '2026-12-02', A.today());

const plans = () => GS.data.plans;
const dayOf = id => GL.programme(plans(), 'home').days.find(d => d.id === id);
const slots = id => dayOf(id).items.map(i => i.slot);
const item = slot => { const f = GL.findItem(plans(), slot); return f ? f.item : null; };
const allItems = () => GL.programme(plans(), 'home').days.reduce((all, d) => all.concat(d.items || []), []);
const TAGGED = /-x\d+-[a-z0-9]{6}$/;
const sheetAct = async re => {
  const s = topSheet();
  const b = s && Array.from(s.querySelectorAll('[data-sheet-act]')).find(x => re.test(x.textContent));
  if (b) { later(); click(b); await sleep(450); }
  return !!b;
};
const pressUndo = async () => {
  const b = $('.toast-action');
  if (b) { later(); click(b); await sleep(450); }
  return !!b;
};
/* What the other device (or another tab) saved arrives: a newer copy of the plan in storage, announced by a storage
   event. It holds everything this device has, plus one more change: another target for the first pull exercise. */
let n = 4;
const outside = async change => {
  later();
  n += 1;
  const copy = JSON.parse(JSON.stringify(GS.data.plans));
  if (change) change(copy); else GL.updateItem(copy, 'home-tue-2', { sets: [n, n] });
  copy.updatedAt = clock;
  const json = JSON.stringify(copy);
  localStorage.setItem('calilog_data_plans', json);
  window.dispatchEvent(new StorageEvent('storage', { key: 'calilog_data_plans', newValue: json }));
  await sleep(300);
  return n;
};
const arrived = k => { const it = item('home-tue-2'); return !!it && it.sets.join() === k + ',' + k; };

// 1. Library: "Add to my plan" gives the new exercise a slot with a tag; Undo takes only that exercise out again
A.go('library'); await sleep(150);
A.open('exercise', 'chin-up'); await sleep(300);
const before1 = allItems().map(i => i.slot);
click('.detail-page:not([hidden]) [data-action="plan"]'); await sleep(350);
const box1 = topSheet() && topSheet().querySelector('input.tick:not(:disabled)');
const day1 = box1 ? box1.value : null;
if (box1) { click(box1); await sleep(100); }
const added1ok = await sheetAct(/Add to plan/);
const new1 = allItems().filter(i => before1.indexOf(i.slot) < 0);
ok('library_add_done', added1ok && new1.length === 1 && new1[0].exerciseId === 'chin-up' && slots(day1).indexOf(new1[0].slot) >= 0, [day1, new1.map(i => i.slot)]);
ok('library_add_slot_has_a_tag', new1.length === 1 && TAGGED.test(new1[0].slot) && new1[0].slot === day1 + '-x1-' + GL.slotTag('chin-up'), new1.map(i => i.slot));
ok('tags_differ_between_exercises', GL.slotTag('chin-up') !== GL.slotTag('dip') && new Set(A.exercises().map(e => GL.slotTag(e.id))).size === A.exercises().length, [GL.slotTag('chin-up'), GL.slotTag('dip')]);
const k1 = await outside();
ok('library_other_device_change_arrived', arrived(k1) && !!$('.toast-action'), [item('home-tue-2').sets, !!$('.toast-action')]);
const undo1 = await pressUndo();
ok('library_undo_takes_only_its_exercise_out', undo1 && new1.length === 1 && !item(new1[0].slot) && allItems().map(i => i.slot).join() === before1.join(), allItems().length);
ok('library_undo_keeps_the_other_change', arrived(k1), item('home-tue-2').sets);

// 2. Skills: "Add to my plan..." on a path step: tagged slots, and Undo removes only those
later();
GS.data.settings.pathLevels.planche = 0;              // the path is started: its current step offers "Add to my plan..."
GS.save('settings');
A.go('skills'); await sleep(150);
A.open('path', 'planche'); await sleep(350);
const before2 = allItems().map(i => i.slot);
click('.detail-page:not([hidden]) [data-action="plan"]'); await sleep(350);
const s2 = topSheet();
const boxes2 = s2 ? Array.from(s2.querySelectorAll('input[data-day]')) : [];
if (boxes2.length && !boxes2.some(b => b.checked)) { click(boxes2[0]); await sleep(100); }
const added2ok = await sheetAct(/Add to plan/);
const new2 = allItems().filter(i => before2.indexOf(i.slot) < 0);
ok('skills_add_done', added2ok && new2.length >= 1, [boxes2.length, new2.map(i => i.slot)]);
ok('skills_add_slots_have_tags', new2.length >= 1 && new2.every(i => TAGGED.test(i.slot) && i.slot.slice(-7) === '-' + GL.slotTag(i.exerciseId)) && new Set(new2.map(i => i.slot)).size === new2.length, new2.map(i => i.slot));
const k2 = await outside();
ok('skills_other_device_change_arrived', arrived(k2) && !!$('.toast-action'), [item('home-tue-2').sets, !!$('.toast-action')]);
const undo2 = await pressUndo();
ok('skills_undo_takes_only_its_exercises_out', undo2 && new2.every(i => !item(i.slot)) && allItems().map(i => i.slot).join() === before2.join(), allItems().length);
ok('skills_undo_keeps_the_other_change', arrived(k2), item('home-tue-2').sets);

// 3. Today: "Remove from my plan", a change arrives from the other device, Undo: the exercise is back in its place
A.go('today'); A.refresh(); await sleep(450);
const wed0 = slots('home-wed');
const more3 = $$(todayScr + ' [data-action="more"]');
if (more3[1]) { click(more3[1]); await sleep(350); }
const rm = topSheet() && topSheet().querySelector('[data-op="remove"]');
if (rm) { later(); click(rm); await sleep(450); }
const removed3ok = await sheetAct(/^Remove$/);
const gone3 = wed0.filter(s => slots('home-wed').indexOf(s) < 0);
ok('today_remove_done', more3.length > 2 && !!rm && removed3ok && gone3.length === 1, [more3.length, !!rm, removed3ok, gone3]);
const k3 = await outside();
ok('today_remove_other_device_change_arrived', arrived(k3) && !!$('.toast-action') && gone3.length === 1 && !item(gone3[0]), [item('home-tue-2').sets, !!$('.toast-action')]);
const undo3 = await pressUndo();
ok('today_undo_puts_the_exercise_back_in_its_place', undo3 && slots('home-wed').join() === wed0.join(), [wed0, slots('home-wed')]);
ok('today_undo_of_remove_keeps_the_other_change', arrived(k3), item('home-tue-2').sets);
ok('today_card_is_back', $$(todayScr + ' [data-action="more"]').length === more3.length, [$$(todayScr + ' [data-action="more"]').length, more3.length]);

// 4. Today: swap an exercise in the plan, a change arrives, Undo: the earlier exercise is back, the change stays
await sleep(5200);                                    // the notice of the Undo above has gone
const ex0 = dayOf('home-wed').items.map(i => i.exerciseId || i.routine);
const more4 = $$(todayScr + ' [data-action="more"]');
if (more4[0]) { click(more4[0]); await sleep(350); }
const sw = topSheet() && topSheet().querySelector('[data-op="swap"]');
if (sw) { click(sw); await sleep(450); }
const pick4 = topSheet() && topSheet().querySelector('.pick-row[data-pick="0"]');
if (pick4) { later(); click(pick4); await sleep(450); }
const one4 = topSheet() && topSheet().querySelector('.pick-row[data-pick="0"]');       // "Only this slot", when it is asked
if (one4) { later(); click(one4); await sleep(450); }
const ex1 = dayOf('home-wed').items.map(i => i.exerciseId || i.routine);
const changed4 = ex0.map((e, i) => (e !== ex1[i] ? i : -1)).filter(i => i >= 0);
ok('today_swap_done', !!sw && !!pick4 && changed4.length === 1 && !!$('.toast-action'), [ex0, ex1]);
const k4 = await outside();
ok('today_swap_other_device_change_arrived', arrived(k4) && !!$('.toast-action'), [item('home-tue-2').sets, !!$('.toast-action')]);
const undo4 = await pressUndo();
ok('today_undo_puts_the_earlier_exercise_back', undo4 && dayOf('home-wed').items.map(i => i.exerciseId || i.routine).join() === ex0.join(), dayOf('home-wed').items.map(i => i.exerciseId || i.routine));
ok('today_undo_of_swap_keeps_the_other_change', arrived(k4), item('home-tue-2').sets);

// 4b. the same swap again, but now the other device swaps that very slot to a third exercise before Undo is pressed:
//     that newer swap is not this device's to undo, and Undo says so
await sleep(5200);
const slot4 = changed4.length === 1 ? dayOf('home-wed').items[changed4[0]].slot : null;
const more5 = $$(todayScr + ' [data-action="more"]');
if (more5[0]) { click(more5[0]); await sleep(350); }
const sw5 = topSheet() && topSheet().querySelector('[data-op="swap"]');
if (sw5) { click(sw5); await sleep(450); }
const pick5 = topSheet() && topSheet().querySelector('.pick-row[data-pick="0"]');
if (pick5) { later(); click(pick5); await sleep(450); }
const one5 = topSheet() && topSheet().querySelector('.pick-row[data-pick="0"]');
if (one5) { later(); click(one5); await sleep(450); }
const mine5 = slot4 && item(slot4) ? item(slot4).exerciseId : null;
const third = A.exercises().map(e => e.id).find(id => id !== mine5 && ex0.indexOf(id) < 0);
await outside(copy => { GL.swapExercise(copy, slot4, third); });
ok('today_other_device_swapped_the_same_slot', !!slot4 && !!third && mine5 !== ex0[changed4[0]] && item(slot4).exerciseId === third && !!$('.toast-action'), [slot4, mine5, third, item(slot4) && item(slot4).exerciseId]);
const undo5 = await pressUndo();
ok('today_undo_leaves_the_newer_swap_alone', undo5 && item(slot4).exerciseId === third, item(slot4) && item(slot4).exerciseId);
ok('today_undo_says_there_was_nothing_to_undo', /nothing to undo/.test(text('.toast-text') || ''), text('.toast-text'));

// 5. nothing odd is left behind
ok('no_error_shown', GS.status().lastError === null && !document.querySelector('.error-card'), GS.status().lastError);
ok('only_own_keys', Object.keys(localStorage).every(k => k.indexOf('calilog_') === 0), Object.keys(localStorage));

const fails = Object.keys(R).filter(k => R[k] !== 'PASS');
return { pass: fails.length === 0, total: Object.keys(R).length, fails, results: R };
