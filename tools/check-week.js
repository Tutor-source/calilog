/*
 * tools/check-week.js - moving the week (Settings > "First session of the week falls on") in a real (headless)
 * browser. A tools/browser.js --eval script; returns { pass, total, fails, results }.
 *
 * Run:
 *   node tools/browser.js index.html --strict --eval tools/check-week.js
 * Every run uses a throw-away browser profile (empty storage). The store's clock (CaliStore._hooks.now) is set by
 * the script, so "today" is Wednesday 2, then Sunday 6, Tuesday 8 and Sunday 13 December 2026 whenever this runs.
 *
 * Covers: Today follows a move at once, behind the open Settings sheet; opening Settings asks the sync store to
 * look at the other device first, and the open sheet follows a plan or start date that arrives from it; the two
 * notes of an older stored plan that name a weekday are reworded by the move; a session already started today
 * stays today's session after the move and the next tick goes into it (no second session), while the day card
 * offers the session the plan now has; the other programme still gets a session of its own; a session with numbers
 * entered but nothing ticked keeps the day as well (also when the move arrives from the other device), but does not
 * take the day back from what was logged since when the week is moved back; an extra session logged on a former
 * rest day stays, is shown as an extra session, and "Start that session" begins the planned one beside it (one
 * session per plan day and date, and it only becomes today's once something is ticked in it; Library "Add to
 * today" and its "Open Today" stay with it; the offer is for today only, not on a rest day, and not while a session
 * is opened on purpose); an extra session left without an exercise gives way to the plan; an earlier date keeps this
 * programme's session although a newer one of the
 * other programme exists, and the week strip measures it against its own plan day; Settings opens with a damaged
 * plan and Reset repairs the row without reopening; the note about the plan start date comes and goes; what
 * Progress says before a start, before a later start date, and on it.
 */
const R = {};
const A = window.CaliApp, GS = window.CaliStore, GL = window.CaliLogic;
const ok = (k, cond, info) => { R[k] = cond ? 'PASS' : 'FAIL' + (info !== undefined ? ' ' + JSON.stringify(info) : ''); };
const todayScr = '.screen[data-screen="today"]';
const progScr = '.screen[data-screen="progress"]';
const topSheet = () => { const l = $$('.sheet-layer:not(.is-closing)'); return l[l.length - 1] || null; };
await waitFor('[data-shell=tab].is-active', 5000);

/* The clock. Every step that saves moves it on a minute, so "most recently updated" is never a tie. */
let clock = new Date(2026, 11, 2, 9, 0, 0).getTime();
GS._hooks.now = () => clock;
const later = () => { clock += 60000; };
const TUE = '2026-12-01', WED = '2026-12-02', SUN = '2026-12-06';
ok('clock_set', A.today() === WED && GL.dowOf(WED) === 3 && GL.dowOf(SUN) === 0, A.today());

const plans = () => GS.data.plans;
const planDay = d => { const h = GL.dayFor(plans(), d); return h && h.day ? h.day : null; };
const planTitle = d => { const day = planDay(d); return day ? day.title : null; };
const heading = () => text(todayScr + ' .today-daycard .card-heading');
const on = d => GS.sessions().filter(s => s.date === d);
const found = d => { const s = A.session.find(d); return s ? s.id : null; };
const doneSets = s => (s && Array.isArray(s.items) ? s.items : []).reduce((n, it) => n + (it && Array.isArray(it.sets) ? it.sets : []).filter(r => r && r.done === true).length, 0);
const ref = n => document.querySelector('.sheet [data-ref="' + n + '"]');
const pressed = () => { const b = document.querySelector('.sheet [data-action="firstday"][aria-pressed="true"]'); return b ? b.getAttribute('data-id') : null; };
const line = () => text(ref('firstdayline'));
const press = async dow => { later(); click('.sheet [data-action="firstday"][data-id="' + dow + '"]'); await sleep(300); };
const prog = async id => { later(); click('.sheet [data-action="prog"][data-id="' + id + '"]'); await sleep(300); };
const openSettings = async () => { A.settings.open({}); await sleep(350); };
const closeSheets = async () => {
  for (let i = 0; i < 4; i++) {
    const l = topSheet();
    if (!l) break;
    click(l.querySelector('.sheet-backdrop'));
    await sleep(320);
  }
};
/* everything ticked in a session: sets done, and (on a mobility day there are no sets) drills and routines */
const logged = s => doneSets(s) + (s && s.checks ? Object.keys(s.checks).filter(k => s.checks[k] === true).length : 0);
const TICKS = ['article.today-ex [data-action="done"]', '[data-action="tickItem"]', '[data-action="tickRoutine"]'];
const tick = async () => {                       // the first thing on Today that is not ticked yet
  later();
  const b = TICKS.map(t => $(todayScr + ' ' + t + '[aria-pressed="false"]')).find(Boolean);
  if (!b) return false;
  click(b);
  await sleep(300);
  return true;
};
const tickShown = () => TICKS.some(t => !!$(todayScr + ' ' + t + '[aria-pressed="true"]'));
const offer = () => $(todayScr + ' [data-action="planDay"]');             // "Start that session" in the day card
const offerText = () => text(todayScr + ' .today-instead');
/* what the other device (or another tab) saved arrives: a newer copy in storage, announced by a storage event */
const outside = async (key, change) => {
  later();
  const copy = JSON.parse(JSON.stringify(GS.data[key]));
  change(copy);
  copy.updatedAt = clock;
  const json = JSON.stringify(copy);
  localStorage.setItem('calilog_data_' + key, json);
  window.dispatchEvent(new StorageEvent('storage', { key: 'calilog_data_' + key, newValue: json }));
  await sleep(300);
};
/* how often the app asks the sync store to look at GitHub (nothing is connected here, so the real call does nothing) */
let pulls = 0;
const realPull = GS.pull;
GS.pull = function () { pulls++; return realPull.apply(GS, arguments); };

// 0. before anything is logged or set, Progress says how the week count begins
A.go('progress'); A.refresh(); await sleep(300);
ok('progress_before_any_start', text(progScr + ' .screen-sub') === 'Your week count starts with your first logged session', text(progScr + ' .screen-sub'));

/* The plan as a device that installed the first release has it stored: two notes name a weekday. */
const OLD = { 'home-fri-2': 'Shorter than Monday. Quality only.', 'home-sat-2': 'Try for 1 more rep than Tuesday.' };
const NOW = {};
Object.keys(OLD).forEach(slot => { const it = GL.findItem(plans(), slot).item; NOW[slot] = it.note; it.note = OLD[slot]; });
later(); GS.save('plans');
A.showDay(null); await sleep(300);

// 1. Today follows the move at once, behind the open Settings sheet, and the weekday notes are reworded
const wedTitle = planTitle(WED);                 // Strength: push + core
ok('today_before', !!wedTitle && heading() === wedTitle, [heading(), wedTitle]);
const pullsBefore = pulls;
await openSettings();
ok('settings_open_looks_at_the_other_device', pulls === pullsBefore + 1, [pullsBefore, pulls]);
ok('row_shown', !!ref('firstday') && !ref('firstday').hidden && pressed() === '1' && ref('firstdaynote').hidden, pressed());
await press(0);                                  // Sunday
const movedTitle = planTitle(WED);               // Rest + mobility: what Thursday had
ok('today_follows_move', pressed() === '0' && !!movedTitle && movedTitle !== wedTitle && heading() === movedTitle, [heading(), movedTitle]);
ok('old_notes_reworded', Object.keys(OLD).every(slot => NOW[slot] !== OLD[slot] && GL.findItem(plans(), slot).item.note === NOW[slot]) &&
  !/than Monday|than Tuesday/.test(localStorage.getItem('calilog_data_plans')), Object.keys(OLD).map(slot => GL.findItem(plans(), slot).item.note));
await press(1);                                  // and back to Monday
ok('today_follows_move_back', pressed() === '1' && heading() === wedTitle, heading());
// the other device moves the week while this sheet is open: the row and Today follow, nothing has to be reopened
await outside('plans', p => { GL.setFirstDay(p, 'home', 5); });
ok('row_follows_the_other_device', GL.firstDay(plans()) === 5 && pressed() === '5' && /^Your week: Fri skill/.test(line()) && heading() === planTitle(WED) && heading() !== wedTitle,
  [GL.firstDay(plans()), pressed(), line(), heading()]);
await press(1);
ok('monday_again', pressed() === '1' && heading() === wedTitle, [pressed(), heading()]);
await closeSheets();

// 2. a session started today stays today's session when the week moves; the next tick goes into it
ok('tick_1', await tick());
const s1 = on(WED)[0];
ok('session_started', on(WED).length === 1 && !!s1 && s1.dayId === planDay(WED).id && doneSets(s1) === 1, on(WED).map(s => [s.dayId, doneSets(s)]));
await openSettings();
await press(0);
ok('started_session_stays', planDay(WED).id !== s1.dayId && found(WED) === s1.id && heading() === wedTitle &&
  !!$(todayScr + ' [data-action="done"][aria-pressed="true"]'), [planDay(WED).id, found(WED), heading()]);
ok('plan_of_today_offered', !!offer() && offerText().indexOf(movedTitle) >= 0, offerText());
const note = () => ref('firstdaynote');
ok('startdate_note_shown', GS.data.settings.startedOn === WED && !note().hidden && note().textContent ===
  'Your plan start date is a Wednesday, but the first session is on Sunday. Make them match (set the start date to a Sunday, or choose Wed here) and each week of your plan begins with its first session.',
  [GS.data.settings.startedOn, note().textContent]);
await closeSheets();
ok('tick_2', await tick());
ok('no_second_session', on(WED).length === 1 && on(WED)[0].id === s1.id && doneSets(on(WED)[0]) === 2, on(WED).map(s => [s.dayId, doneSets(s)]));

// 3. the other programme still gets a session of its own for today
await openSettings();
await prog('gym');
ok('other_programme_own_session', plans().active === 'gym' && found(WED) === null && heading() === planTitle(WED), [found(WED), heading()]);
await prog('home');
ok('back_to_this_programme', found(WED) === s1.id && heading() === wedTitle, [found(WED), heading()]);

// 4. the note about the plan start date goes when both have the same weekday, whichever of the two is changed
later(); type('.sheet [data-ref="started"]', SUN); await sleep(300);
ok('startdate_note_gone', GS.data.settings.startedOn === SUN && note().hidden && text(ref('weekline')) === 'Your plan starts on Sunday 6 December.',
  [note().textContent, text(ref('weekline'))]);
await press(1);
ok('startdate_note_back', !note().hidden && /Sunday/.test(note().textContent) && /Monday/.test(note().textContent), note().textContent);
await press(0);
ok('startdate_note_gone_again', note().hidden, note().textContent);
// the other device sets another start date while this sheet is open: the date, its line and the note follow
const soundWas = ref('sound').checked;
await outside('settings', s => { s.startedOn = '2026-12-07'; s.restSound = false; });
ok('startdate_follows_the_other_device', ref('started').value === '2026-12-07' && text(ref('weekline')) === 'Your plan starts on Monday 7 December.' &&
  !note().hidden && /Monday/.test(note().textContent), [ref('started').value, text(ref('weekline')), note().textContent]);
ok('sound_switch_follows_the_other_device', soundWas === true && ref('sound').checked === false, [soundWas, ref('sound').checked]);
later(); type('.sheet [data-ref="started"]', SUN); await sleep(300);
ok('startdate_sunday_again', GS.data.settings.startedOn === SUN && note().hidden, [GS.data.settings.startedOn, note().textContent]);
await closeSheets();

// 5. Progress says when a plan with a later start date begins
A.go('progress'); A.refresh(); await sleep(300);
ok('progress_says_when_plan_starts', text(progScr + ' .screen-sub') === 'Your plan starts on Sunday 6 December', text(progScr + ' .screen-sub'));
A.showDay(null); await sleep(250);

// 6. Settings opens with a damaged weekday in the plan (a hand-edited backup, a bad sync file); Reset repairs the row
const hd = plans().programmes.home.days;
hd[3].dow = 9; hd[2].type = null; hd[5] = null;
later(); GS.save('plans');
await openSettings();
ok('settings_opens_with_damaged_plan', !!ref('firstday') && !ref('firstday').hidden && pressed() === '0' && line().split(',').length === 5 &&
  / session[,.]/.test(line()) && !/undefined|null/.test(line()), line());
later(); click('.sheet [data-action="reset"]'); await sleep(350);
const okBtn = topSheet() ? Array.from(topSheet().querySelectorAll('[data-sheet-act]')).find(b => b.textContent.trim() === 'Reset') : null;
if (okBtn) { click(okBtn); await sleep(450); }
ok('reset_repaints_the_week', !!okBtn && pressed() === '0' &&
  line() === 'Your week: Sun skill, Mon strength, Tue strength, Wed mobility, Thu skill, Fri strength, Sat rest.', line());

// 7. a session with numbers entered and nothing ticked keeps the day as well (what was prepared stays on Today),
//    and the day card offers the session the plan now has
const live1 = GS.get('sessions', s1.id);
live1.items.forEach(it => (it.sets || []).forEach(r => { r.done = false; }));
later(); A.session.save(live1);
A.refresh(); await sleep(300);
const prepared = GS.get('sessions', s1.id).items.some(it => (it.sets || []).some(r => r && r.value != null));   // numbers entered, nothing ticked
ok('prepared_session_keeps_the_day', prepared && GL.isEmpty(GS.get('sessions', s1.id)) && planDay(WED).id !== s1.dayId && found(WED) === s1.id && heading() === wedTitle &&
  !!offer() && offerText().indexOf(movedTitle) >= 0, [prepared, found(WED), heading(), offerText()]);

// 7b. the session the plan now has is started and logged; then the week is moved back: what was logged stays on
//     Today, although the day planned again has a session of its own (the one with nothing ticked)
await closeSheets();
later(); click(offer()); await sleep(350);
const s2 = on(WED).find(s => s.id !== s1.id);
ok('plan_of_today_started', on(WED).length === 2 && !!s2 && s2.dayId === planDay(WED).id && found(WED) === s2.id && heading() === movedTitle && !offer(),
  [on(WED).map(s => [s.dayId, logged(s)]), heading()]);
// of two sessions with nothing logged, the one of the planned day is today's, also when the other was saved last
const older = GS.get('sessions', s1.id);
older.items[0].sets[0].value = 9;
later(); A.session.save(older);
click(todayScr + ' [data-action="date"][data-date="' + WED + '"]'); await sleep(300);     // today in the week strip: nothing is opened on purpose any more
ok('planned_session_first_among_unlogged', A.state.todaySessionId === null && GL.isEmpty(GS.get('sessions', s1.id)) && !!s2 && GL.isEmpty(GS.get('sessions', s2.id)) &&
  GS.get('sessions', s1.id).updatedAt > GS.get('sessions', s2.id).updatedAt && found(WED) === s2.id && heading() === movedTitle,
  [A.state.todaySessionId, on(WED).map(s => [s.dayId, s.updatedAt]), found(WED) === s1.id ? 'the earlier one' : found(WED)]);
ok('tick_3', await tick());
A.showDay(null); await sleep(300);
ok('new_day_logged', on(WED).length === 2 && !!s2 && logged(GS.get('sessions', s2.id)) === 1 && found(WED) === s2.id && heading() === movedTitle,
  [on(WED).map(s => [s.dayId, logged(s)]), heading()]);
await openSettings();
await press(1);                                  // the week starts on Monday again
ok('logged_sets_stay_after_move_back', planDay(WED).id === s1.dayId && !!s2 && found(WED) === s2.id && heading() === movedTitle && tickShown(),
  [planDay(WED).id, found(WED) === s1.id ? 'the one with nothing ticked' : found(WED), heading()]);
await closeSheets();
ok('tick_4', await tick());
ok('move_back_no_other_session', on(WED).length === 2 && logged(GS.get('sessions', s1.id)) === 0 && !!s2 && logged(GS.get('sessions', s2.id)) === 2,
  on(WED).map(s => [s.dayId, logged(s)]));

// 8. an extra session logged on a rest day stays when that date gets a training day (Sunday is the rest day now)
clock = new Date(2026, 11, 6, 9, 0, 0).getTime();
A.showDay(null); await sleep(300);
ok('sunday_is_a_rest_day', A.today() === SUN && !!planDay(SUN) && planDay(SUN).items.length === 0 && on(SUN).length === 0, [A.today(), heading()]);
later(); click(todayScr + ' [data-action="logAnyway"]'); await sleep(300);
const blank = on(SUN)[0];
if (blank) { GL.addExercise(blank, 'dip', A.exercise('dip')); later(); A.session.save(blank); A.refresh(); await sleep(300); }
ok('tick_extra', !!blank && await tick());
const extra = on(SUN)[0];
ok('extra_session_logged', on(SUN).length === 1 && !!extra && extra.dayId == null && doneSets(extra) === 1 && found(SUN) === extra.id, on(SUN).map(s => [s.dayId, doneSets(s)]));
await openSettings();
await press(0);                                  // Sunday now has the first session of the week
ok('extra_session_stays', !!planDay(SUN) && planDay(SUN).items.length > 0 && !!extra && found(SUN) === extra.id && heading() === 'Extra session',
  [planDay(SUN) && planDay(SUN).id, found(SUN), heading()]);
await prog('gym');
ok('extra_not_under_other_programme', found(SUN) === null, found(SUN));
await prog('home');
ok('extra_back', !!extra && found(SUN) === extra.id, found(SUN));
await closeSheets();

// 8b. the extra session is shown as what it is, and the session the plan now has today can be started beside it
const sunTitle = planTitle(SUN);                 // Skill A
ok('extra_shown_as_extra', heading() === 'Extra session' && text(todayScr + ' .today-sub2').indexOf(sunTitle) < 0 && !!offer() && offerText().indexOf(sunTitle) >= 0,
  [heading(), text(todayScr + ' .today-sub2'), offerText()]);
// (the same plan day was begun a week earlier and left empty: that one belongs to its own date and is not taken up)
const weekAgo = '2026-11-29';
const stale = GL.newSession({ id: GS.uid('s'), date: weekAgo, programme: plans().programmes.home, day: planDay(SUN), now: clock - 86400000 });
A.session.save(stale);
// a session of another date left opened (the app stayed open over midnight) does not hide the offer
A.state.todaySessionId = s1.id; A.refresh(); await sleep(300);
ok('offer_despite_a_session_opened_on_another_date', found(SUN) === extra.id && !!offer(), [A.state.todaySessionId, found(SUN)]);
A.state.todaySessionId = null; A.refresh(); await sleep(300);
later();
const offerBtn = offer();
click(offerBtn); click(offerBtn);               // pressed twice in a hurry: one session, and the first notice stays
await sleep(350);
const y = on(SUN).find(s => s.dayId === planDay(SUN).id);
ok('plan_session_started', on(SUN).length === 2 && !!y && y.id !== stale.id && on(weekAgo).length === 1 && logged(y) === 0 && found(SUN) === y.id && heading() === sunTitle && !offer(),
  [on(SUN).map(s => [s.dayId, logged(s)]), on(weekAgo).length, heading()]);
ok('second_press_is_quiet', text('.toast') === 'Started ' + sunTitle + '. What you logged earlier today is in Progress.', text('.toast'));
A.showDay(null); await sleep(300);               // left before anything was ticked in it: what was logged is on Today again
ok('plan_session_not_begun_gives_way', !!extra && found(SUN) === extra.id && !!offer(), [found(SUN) === (y && y.id) ? 'the empty one' : found(SUN)]);
// a session opened on purpose ("Edit this session") is not interrupted by the offer; today in the week strip ends that
A.showDay(null, extra.id); await sleep(300);
ok('no_offer_while_a_session_is_opened_on_purpose', A.state.todaySessionId === extra.id && found(SUN) === extra.id && !offer(), [A.state.todaySessionId, !!offer()]);
click(todayScr + ' [data-action="date"][data-date="' + SUN + '"]'); await sleep(300);
ok('offer_back_after_today_in_the_strip', A.state.todaySessionId === null && found(SUN) === extra.id && !!offer(), [A.state.todaySessionId, !!offer()]);
later(); click(offer()); await sleep(350);
ok('plan_session_taken_up_again', on(SUN).length === 2 && !!y && found(SUN) === y.id, on(SUN).map(s => [s.dayId, logged(s)]));
// Library "Add to today" goes into the session that was started, and its "Open Today" shows that session again
const extraNow = GS.get('sessions', extra.id), yNow = GS.get('sessions', y.id);
const has = (s, id) => (s.items || []).some(it => it && it.exerciseId === id);
const addEx = A.exercises().find(e => e.kind === 'work' && !has(extraNow, e.id) && !has(yNow, e.id));
A.go('library'); await sleep(150);
A.open('exercise', addEx.id); await sleep(250);
later(); click('.detail-page:not([hidden]) [data-action="today"]'); await sleep(300);
const openBtn = $('.toast-action');
if (openBtn) { click(openBtn); await sleep(350); }
if (typeof A.closeDetail === 'function') { A.closeDetail(); await sleep(150); }
ok('library_add_stays_with_the_started_session', !!openBtn && has(GS.get('sessions', y.id), addEx.id) && !has(GS.get('sessions', extra.id), addEx.id) &&
  location.hash === '#/today' && found(SUN) === y.id && heading() === sunTitle, [addEx.id, location.hash, found(SUN) === extra.id ? 'the earlier session' : found(SUN), heading()]);
ok('tick_plan', await tick());
A.showDay(null); await sleep(300);
ok('plan_session_is_todays_once_begun', !!y && found(SUN) === y.id && logged(GS.get('sessions', y.id)) === 1 && logged(GS.get('sessions', extra.id)) === 1 &&
  heading() === sunTitle && !offer(), [on(SUN).map(s => [s.dayId, logged(s)]), heading()]);

// 9. an earlier date keeps this programme's session, although a newer session of the other programme is there too;
//    the week strip measures that unfinished session against its own plan day, not the day now planned for the date
const mk = (programmeId, day, now) => {
  const s = GL.newSession({ id: GS.uid('s'), date: TUE, programme: plans().programmes[programmeId], day, now });
  s.items[0].sets[0] = { value: 5, rir: 2, done: true };
  return s;
};
const tueDay = plans().programmes.home.days.find(d => d.id === 'home-tue');
const hx = mk('home', tueDay, clock - 7200000);
hx.items.forEach(it => { it.sets = Array.from({ length: it.target.sets[0] }, () => ({ value: it.target.range[0], rir: 2, done: true })); });
GL.resolveDay(tueDay).forEach(e => { if (e.type === 'routine') hx.checks[e.item.slot] = true; });   // everything done, not finished
const gx = mk('gym', plans().programmes.gym.days[0], clock - 3600000);
A.session.save(hx); A.session.save(gx);
ok('earlier_day_keeps_its_session', !!planDay(TUE) && planDay(TUE).id !== 'home-tue' && on(TUE).length === 2 && found(TUE) === hx.id,
  [planDay(TUE) && planDay(TUE).id, on(TUE).map(s => [s.dayId, s.updatedAt]), found(TUE) === gx.id ? 'the other programme' : found(TUE)]);
A.showDay(null); await sleep(300);
const cell = $(todayScr + ' .today-day[data-date="' + TUE + '"]');
ok('strip_measures_own_day', !!cell && hx.finishedAt == null && cell.classList.contains('st-done'), cell && cell.className);
A.showDay(TUE); await sleep(300);                // looking at that earlier date: its session, and no offer (only today has one)
ok('no_offer_on_an_earlier_date', A.state.todayDate === TUE && found(TUE) === hx.id && heading() === hx.title && !offer(), [A.state.todayDate, heading(), !!offer()]);
A.showDay(null); await sleep(300);

// 10. on the start date Progress counts week 1
A.go('progress'); A.refresh(); await sleep(300);
ok('progress_week_one_on_the_start_date', text(progScr + ' .screen-sub') === 'Week 1 of your plan', text(progScr + ' .screen-sub'));

// 11. a number is entered and nothing ticked, then the move arrives from the other device: the session stays on
//     Today with the number in it, the next tick goes into it, and the date has one session
clock = new Date(2026, 11, 8, 9, 0, 0).getTime();   // Tuesday 8 December 2026
const TUE2 = '2026-12-08';
A.showDay(null); await sleep(300);
const tue2Title = planTitle(TUE2);
later(); click(todayScr + ' article.today-ex [data-action="inc"]'); await sleep(300);
const p1 = on(TUE2)[0];
ok('number_entered', A.today() === TUE2 && on(TUE2).length === 1 && !!p1 && p1.dayId === planDay(TUE2).id && GL.isEmpty(p1) &&
  p1.items.some(it => (it.sets || []).some(r => r && r.value != null)), [A.today(), on(TUE2).map(s => [s.dayId, logged(s)])]);
await outside('plans', p => { GL.setFirstDay(p, 'home', 1); });
ok('prepared_session_survives_a_move_from_the_other_device', !!p1 && planDay(TUE2).id !== p1.dayId && found(TUE2) === p1.id && heading() === tue2Title &&
  !!offer() && offerText().indexOf(planTitle(TUE2)) >= 0, [planDay(TUE2).id, found(TUE2), heading(), offerText()]);
ok('tick_5', await tick());
ok('and_the_tick_goes_into_it', on(TUE2).length === 1 && !!p1 && found(TUE2) === p1.id && logged(on(TUE2)[0]) === 1, on(TUE2).map(s => [s.dayId, logged(s)]));

// 11b. a rest day (the week starts on Monday again, so Sunday 13 December). An extra session begun and left without
//      an exercise has nothing to keep: when the date gets a training day the plan is shown, and it is back when the
//      date is a rest day again. A session of a training day on a rest day stays, and there is nothing to offer.
clock = new Date(2026, 11, 13, 9, 0, 0).getTime();
const SUN2 = '2026-12-13';
A.showDay(null); await sleep(300);
later(); click(todayScr + ' [data-action="logAnyway"]'); await sleep(300);
const bare = on(SUN2)[0];
ok('bare_extra_session', A.today() === SUN2 && planDay(SUN2).items.length === 0 && on(SUN2).length === 1 && !!bare && bare.dayId == null && bare.items.length === 0 &&
  found(SUN2) === bare.id && heading() === 'Extra session', [A.today(), on(SUN2).length, heading()]);
await outside('plans', p => { GL.setFirstDay(p, 'home', 0); });
ok('bare_extra_session_gives_way_to_the_plan', planDay(SUN2).items.length > 0 && found(SUN2) === null && heading() === planTitle(SUN2) && !offer(), [found(SUN2), heading()]);
await outside('plans', p => { GL.setFirstDay(p, 'home', 1); });
ok('bare_extra_session_back_on_the_rest_day', planDay(SUN2).items.length === 0 && !!bare && found(SUN2) === bare.id, [found(SUN2), heading()]);
const rs = GL.newSession({ id: GS.uid('s'), date: SUN2, programme: plans().programmes.home, day: plans().programmes.home.days.find(d => d.id === 'home-sat'), now: clock });
rs.items[0].sets[0] = { value: 5, rir: 2, done: true };
later(); A.session.save(rs); A.showDay(null); await sleep(300);
ok('no_offer_on_a_rest_day', found(SUN2) === rs.id && heading() === rs.title && !offer(), [found(SUN2) === (bare && bare.id) ? 'the bare extra session' : found(SUN2), heading(), !!offer()]);

// 12. a start date that is not a date (a hand-edited backup) reads as "not set", in Settings and on Progress
GS.data.settings.startedOn = 'garbage';
later(); GS.save('settings');
await openSettings();
ok('settings_with_a_start_date_that_is_no_date', text(ref('weekline')) === 'Set the day you started, so the app knows which week of the plan you are in.' && note().hidden,
  [text(ref('weekline')), note().textContent]);
await closeSheets();
A.go('progress'); A.refresh(); await sleep(300);
ok('progress_with_a_start_date_that_is_no_date', text(progScr + ' .screen-sub') === 'Your week count starts with your first logged session', text(progScr + ' .screen-sub'));

const fails = Object.keys(R).filter(k => R[k] !== 'PASS');
return { pass: fails.length === 0, total: Object.keys(R).length, fails, results: R };
