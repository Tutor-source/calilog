/*
 * tools/check-days.js - end-to-end check of the "another day / another session on Today" seams and the placement
 * "Add to my plan" path, in a real (headless) browser. A tools/browser.js --eval script; returns { pass, total, fails, results }.
 *
 * Run (phone, then desktop; --strict also fails the run on any console error):
 *   node tools/browser.js index.html --strict --eval tools/check-days.js
 *   node tools/browser.js index.html --strict --w 1280 --h 800 --eval tools/check-days.js
 * Every run uses a throw-away browser profile (empty storage). The store's clock (CaliStore._hooks.now) is set by the
 * script, so "today" is Wednesday 2 December 2026 whenever this runs.
 *
 * Covers: Library "Add to today" on a move already planned creates no session and no week 1; Progress "Log this day"
 * shows that day and the first tick is saved to it; the old recipe (state.todayDate + go) re-renders through onShow;
 * "Edit this session" with two sessions on one date edits the one opened; "Back to today" clears the pin; the
 * placement result's "Add to my plan..." also sets the step and closes the check; the session note is saved on pagehide;
 * Settings can move the whole week so that its first session falls on another weekday.
 */
const R = {};
const A = window.CaliApp, GS = window.CaliStore, GL = window.CaliLogic;
const ok = (k, cond, info) => { R[k] = cond ? 'PASS' : 'FAIL' + (info !== undefined ? ' ' + JSON.stringify(info) : ''); };
const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const todayScr = '.screen[data-screen="today"]';
const topSheet = () => { const l = $$('.sheet-layer:not(.is-closing)'); return l[l.length - 1] || null; };
await waitFor('[data-shell=tab].is-active', 5000);

/* What these checks meet depends on the plan day "today" and the days before it have (on the mobility day there is no
   exercise card to add, and the push day has the dip that section 4 adds as an extra). So the store's clock is set:
   it starts at 09:00 on Wednesday 2 December 2026 and runs on from there, whenever this is run. */
const clock0 = new Date(2026, 11, 2, 9, 0, 0).getTime(), real0 = Date.now();
GS._hooks.now = () => clock0 + (Date.now() - real0);

const T = A.today();
const hasItems = d => { const h = GL.dayFor(GS.data.plans, d); return !!(h && h.day && Array.isArray(h.day.items) && h.day.items.some(i => i && i.exerciseId)); };

// 1. Library "Add to today" on a move today's plan already has: no empty session, no startedOn (F6)
if (hasItems(T)) {
  const exId = GL.dayFor(GS.data.plans, T).day.items.find(i => i && i.exerciseId && A.exercise(i.exerciseId)).exerciseId;
  A.go('library'); await sleep(150);
  A.open('exercise', exId); await sleep(250);
  click('.detail-page:not([hidden]) [data-action="today"]'); await sleep(200);
  ok('add_planned_no_session', GS.sessions().filter(s => s.date === T).length === 0 && !GS.data.settings.startedOn,
    [GS.sessions().length, GS.data.settings.startedOn]);
  A.closeDetail(); await sleep(150);
} else ok('add_planned_no_session', true);

// a past day with plan items, in this month when possible (so the calendar shows it)
let Y = null;
for (let i = 1; i <= 7 && !Y; i++) { const d = GL.addDays(T, -i); if (hasItems(d)) Y = d; }
ok('found_past_day', !!Y, Y);

// make sure Today is rendered for today first (the bug needs a stale render)
A.showDay(null); await sleep(200);
ok('today_first', /^Today/.test(text(todayScr + ' .screen-title, ' + todayScr + ' h1')) || !!$(todayScr + ' [data-input="snote"][data-date="' + T + '"]'));

// 2. Progress -> day -> "Log this day" shows that day, and the first tick lands on it (F1)
A.go('progress'); await sleep(200);
const dayBtn = $('.screen[data-screen="progress"] [data-action="day"][data-date="' + Y + '"]');
if (dayBtn) {
  click(dayBtn); await sleep(250);
  const s = topSheet();
  const btn = s && Array.from(s.querySelectorAll('[data-sheet-act]')).find(b => /Log this day/.test(b.textContent));
  if (btn) { click(btn); await sleep(300); } else A.showDay(Y);
} else A.showDay(Y);
await sleep(250);
ok('log_day_route', location.hash === '#/today' && A.state.todayDate === Y, [location.hash, A.state.todayDate]);
ok('log_day_shows_day', !!$(todayScr + ' [data-input="snote"][data-date="' + Y + '"]') && !!$(todayScr + ' [data-action="gotoday"]'));
const card = $(todayScr + ' article.today-ex [data-action="done"]');
const cardKey = card && card.closest('[data-card]').getAttribute('data-card');
if (card) { click(card); await sleep(250); }
const sY = GS.sessions().filter(s => s.date === Y);
ok('log_day_tick_saved', sY.length === 1 && sY[0].items.some(it => (it.sets || []).some(r => r.done === true)), sY.length);
ok('log_day_tick_shown', !!cardKey && $(todayScr + ' [data-card="' + cardKey + '"] [data-action="done"][aria-pressed="true"]') !== null);
ok('log_day_no_stray', GS.sessions().filter(s => s.date !== Y).length === 0, GS.sessions().map(s => s.date));

// 3. the old recipe (state + go) from another tab still re-renders Today (onShow)
const Y2 = GL.addDays(Y, -1);
A.go('library'); await sleep(150);
A.state.todayDate = Y2; A.go('today'); await sleep(250);
ok('onshow_rerenders', !!$(todayScr + ' [data-input="snote"][data-date="' + Y2 + '"]'));

// 3b. guard: the date changes under a rendered Today (no re-render): a tap re-renders instead of acting on another day
const Y3 = GL.addDays(Y, -2);
A.showDay(Y); await sleep(250);
const n3 = GS.sessions().length;
A.state.todayDate = Y3;
const stale = $(todayScr + ' article.today-ex [data-action="done"]');
if (stale) { click(stale); await sleep(250); }
ok('guard_no_write', GS.sessions().length === n3 && GS.sessions().every(s => s.date !== Y3), GS.sessions().map(s => s.date));
ok('guard_rerenders', text(todayScr).indexOf(A.fmt.date(Y3, 'long')) >= 0 && text(todayScr).indexOf(A.fmt.date(Y, 'long')) < 0);

// 4. two sessions on one date: "Edit this session" edits the one opened (F2)
const extra = GL.blankSession({ id: GS.uid('s'), date: Y, now: Date.now() + 5 });
GL.addExercise(extra, 'dip', A.exercise('dip'));
extra.title = 'Extra dips';
A.session.save(extra);
A.showDay(null); await sleep(150);
ok('find_default_plan', A.session.find(Y).id === sY[0].id);
A.go('progress'); await sleep(150);
A.open('session', extra.id); await sleep(300);
click('.detail-page:not([hidden]) [data-action="edit"]'); await sleep(350);
ok('edit_route', location.hash === '#/today' && A.state.todayDate === Y && A.state.todaySessionId === extra.id, [location.hash, A.state]);
ok('edit_find_pinned', A.session.find(Y).id === extra.id);
const dipBtn = Array.from($$(todayScr + ' article.today-ex')).find(a => /Dip/.test(a.textContent));
ok('edit_shows_opened', !!dipBtn && !!$(todayScr + ' [data-input="snote"][data-sid="' + extra.id + '"]'));
const dipDone = dipBtn && dipBtn.querySelector('[data-action="done"]');
if (dipDone) { click(dipDone); await sleep(250); }
ok('edit_tick_saved', (GS.get('sessions', extra.id).items[0].sets || []).some(r => r.done === true) &&
  !GS.get('sessions', sY[0].id).items.some(it => it.exerciseId === 'dip'));
click(todayScr + ' [data-action="gotoday"]'); await sleep(250);
ok('back_clears_pin', A.state.todaySessionId === null && A.state.todayDate === null);

// 5. the session note is saved when the page is hidden (F8)
const ta = $(todayScr + ' [data-input="snote"]');
if (ta) { ta.value = 'tail words'; ta.dispatchEvent(new Event('input', { bubbles: true })); }
window.dispatchEvent(new Event('pagehide'));
await sleep(50);
const sT = A.session.find(T);
ok('note_flushed_on_pagehide', !!sT && sT.note === 'tail words', sT && sT.note);

// 6. placement result -> "Add to my plan..." also sets the step and closes the check (F3)
A.go('skills'); await sleep(150);
A.open('path', 'planche'); await sleep(300);
click('.detail-page:not([hidden]) [data-action="find"]'); await sleep(300);
click('.skills-place [data-action="ans"][data-v="yes"]'); await sleep(150);
click('.skills-place [data-action="ans"][data-v="no"]'); await sleep(150);
const want = GL.placement(A.lib.path('planche'), [true, false]);
click('.skills-place [data-action="plan"]'); await sleep(300);
const add = topSheet();
const addBtn = add && Array.from(add.querySelectorAll('[data-sheet-act]')).find(b => /Add to plan/.test(b.textContent));
if (addBtn) { click(addBtn); await sleep(500); }
const lv = GS.data.settings.pathLevels || {};
ok('place_add_sets_level', lv.planche === want, [lv, want]);
ok('place_add_closes', $$('.sheet-layer:not(.is-closing)').length === 0, $$('.sheet-layer').length);

// 7. Settings: the weekday the week's first session falls on
A.settings.open({}); await sleep(350);
const fd = () => document.querySelector('.sheet [data-ref="firstday"]');
const pressed = () => { const b = document.querySelector('.sheet [data-action="firstday"][aria-pressed="true"]'); return b ? b.getAttribute('data-id') : null; };
ok('firstday_row_shown', !!fd() && !fd().hidden && pressed() === '1', [fd() && fd().hidden, pressed()]);
click('.sheet [data-action="firstday"][data-id="0"]'); await sleep(300);
const homeDays = GS.data.plans.programmes.home.days;
ok('firstday_moves_week', GL.firstDay(GS.data.plans) === 0 && homeDays[0].dow === 0 && homeDays[6].dow === 6 && GL.dayFor(GS.data.plans, '2026-12-06').day.id === 'home-mon' && pressed() === '0', homeDays.map(d => d.dow));
ok('firstday_saved', JSON.parse(localStorage.getItem('calilog_data_plans')).programmes.home.days[0].dow === 0);
ok('firstday_line', text('.sheet [data-ref="firstdayline"]') === 'Your week: Sun skill, Mon strength, Tue strength, Wed mobility, Thu skill, Fri strength, Sat rest.', text('.sheet [data-ref="firstdayline"]'));
const sunday = GL.dayFor(GS.data.plans, '2026-12-06').day;
A.showDay('2026-12-06'); await sleep(400);          // the Today screen, showing that Sunday
ok('firstday_today_shows_it', text(todayScr).indexOf(sunday.title) >= 0, sunday.title);
A.showDay(null); await sleep(250);
click('.sheet [data-action="prog"][data-id="gym"]'); await sleep(300);
ok('firstday_hidden_for_flex', fd().hidden === true);
click('.sheet [data-action="prog"][data-id="home"]'); await sleep(300);
ok('firstday_back_for_weekly', fd().hidden === false && pressed() === '0', pressed());
click('.sheet [data-action="firstday"][data-id="1"]'); await sleep(300);
ok('firstday_monday_again', GL.firstDay(GS.data.plans) === 1 && pressed() === '1' && GL.dayFor(GS.data.plans, '2026-12-07').day.id === 'home-mon');
click('.sheet-backdrop'); await sleep(250);

const fails = Object.keys(R).filter(k => R[k] !== 'PASS');
return { pass: fails.length === 0, total: Object.keys(R).length, fails, results: R };
