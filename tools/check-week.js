/*
 * tools/check-week.js - moving the week (Settings > "First session of the week falls on") in a real (headless)
 * browser. A tools/browser.js --eval script; returns { pass, total, fails, results }.
 *
 * Run:
 *   node tools/browser.js index.html --strict --eval tools/check-week.js
 * Every run uses a throw-away browser profile (empty storage). The store's clock (CaliStore._hooks.now) is set by
 * the script, so "today" is Wednesday 2 December 2026 and later Sunday 6 December 2026 whenever this runs.
 *
 * Covers: Today follows a move at once, behind the open Settings sheet; the two notes of an older stored plan that
 * name a weekday are reworded by the move; a session already started today stays today's session after the move
 * and the next tick goes into it (no second session); the other programme still gets a session of its own; an
 * emptied session lets go of the day; an extra session logged on a former rest day stays; an earlier date keeps
 * this programme's session although a newer one of the other programme exists; Settings opens with a damaged
 * weekday in the plan and Reset repairs the row without reopening; the note about the plan start date comes and
 * goes; Progress says when a plan with a later start date begins.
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
const tick = async () => {                       // the first set on Today that is not ticked yet
  later();
  const b = $(todayScr + ' article.today-ex [data-action="done"][aria-pressed="false"]');
  if (!b) return false;
  click(b);
  await sleep(300);
  return true;
};

/* The plan as a device that installed the first release has it stored: two notes name a weekday. */
const OLD = { 'home-fri-2': 'Shorter than Monday. Quality only.', 'home-sat-2': 'Try for 1 more rep than Tuesday.' };
const NOW = {};
Object.keys(OLD).forEach(slot => { const it = GL.findItem(plans(), slot).item; NOW[slot] = it.note; it.note = OLD[slot]; });
later(); GS.save('plans');
A.showDay(null); await sleep(300);

// 1. Today follows the move at once, behind the open Settings sheet, and the weekday notes are reworded
const wedTitle = planTitle(WED);                 // Strength: push + core
ok('today_before', !!wedTitle && heading() === wedTitle, [heading(), wedTitle]);
await openSettings();
ok('row_shown', !!ref('firstday') && !ref('firstday').hidden && pressed() === '1' && ref('firstdaynote').hidden, pressed());
await press(0);                                  // Sunday
const movedTitle = planTitle(WED);               // Rest + mobility: what Thursday had
ok('today_follows_move', pressed() === '0' && !!movedTitle && movedTitle !== wedTitle && heading() === movedTitle, [heading(), movedTitle]);
ok('old_notes_reworded', Object.keys(OLD).every(slot => NOW[slot] !== OLD[slot] && GL.findItem(plans(), slot).item.note === NOW[slot]) &&
  !/than Monday|than Tuesday/.test(localStorage.getItem('calilog_data_plans')), Object.keys(OLD).map(slot => GL.findItem(plans(), slot).item.note));
await press(1);                                  // and back to Monday
ok('today_follows_move_back', pressed() === '1' && heading() === wedTitle, heading());
await closeSheets();

// 2. a session started today stays today's session when the week moves; the next tick goes into it
ok('tick_1', await tick());
const s1 = on(WED)[0];
ok('session_started', on(WED).length === 1 && !!s1 && s1.dayId === planDay(WED).id && doneSets(s1) === 1, on(WED).map(s => [s.dayId, doneSets(s)]));
await openSettings();
await press(0);
ok('started_session_stays', planDay(WED).id !== s1.dayId && found(WED) === s1.id && heading() === wedTitle &&
  !!$(todayScr + ' [data-action="done"][aria-pressed="true"]'), [planDay(WED).id, found(WED), heading()]);
const note = () => ref('firstdaynote');
ok('startdate_note_shown', GS.data.settings.startedOn === WED && !note().hidden && /Wednesday/.test(note().textContent) && /Sunday/.test(note().textContent),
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
await closeSheets();

// 5. Progress says when a plan with a later start date begins
A.go('progress'); A.refresh(); await sleep(300);
ok('progress_says_when_plan_starts', text(progScr + ' .screen-sub') === 'Your plan starts on Sunday 6 December', text(progScr + ' .screen-sub'));
A.showDay(null); await sleep(250);

// 6. Settings opens with a damaged weekday in the plan (a hand-edited backup, a bad sync file); Reset repairs the row
const hd = plans().programmes.home.days;
hd[3].dow = 9; hd[2].type = null;
later(); GS.save('plans');
await openSettings();
ok('settings_opens_with_damaged_plan', !!ref('firstday') && !ref('firstday').hidden && pressed() === '0' && line().split(',').length === 6 &&
  / session[,.]/.test(line()) && !/undefined|null/.test(line()), line());
later(); click('.sheet [data-action="reset"]'); await sleep(350);
const okBtn = topSheet() ? Array.from(topSheet().querySelectorAll('[data-sheet-act]')).find(b => b.textContent.trim() === 'Reset') : null;
if (okBtn) { click(okBtn); await sleep(450); }
ok('reset_repaints_the_week', !!okBtn && pressed() === '0' &&
  line() === 'Your week: Sun skill, Mon strength, Tue strength, Wed mobility, Thu skill, Fri strength, Sat rest.', line());

// 7. a session with nothing left in it lets go of the day
const live1 = GS.get('sessions', s1.id);
live1.items.forEach(it => (it.sets || []).forEach(r => { r.done = false; }));
later(); A.session.save(live1);
A.refresh(); await sleep(300);
ok('emptied_session_lets_go', GL.isEmpty(GS.get('sessions', s1.id)) && found(WED) === null && heading() === planTitle(WED) && heading() !== wedTitle,
  [found(WED), heading()]);

// 8. an extra session logged on a rest day stays when that date gets a training day
await press(1);                                  // the week starts on Monday again: Sunday is the rest day
await closeSheets();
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

// 9. an earlier date keeps this programme's session, although a newer session of the other programme is there too
const mk = (programmeId, day, now) => {
  const s = GL.newSession({ id: GS.uid('s'), date: TUE, programme: plans().programmes[programmeId], day, now });
  s.items[0].sets[0] = { value: 5, rir: 2, done: true };
  return s;
};
const hx = mk('home', plans().programmes.home.days.find(d => d.id === 'home-tue'), clock - 7200000);
const gx = mk('gym', plans().programmes.gym.days[0], clock - 3600000);
A.session.save(hx); A.session.save(gx);
ok('earlier_day_keeps_its_session', !!planDay(TUE) && planDay(TUE).id !== 'home-tue' && on(TUE).length === 2 && found(TUE) === hx.id,
  [planDay(TUE) && planDay(TUE).id, on(TUE).map(s => [s.dayId, s.updatedAt]), found(TUE) === gx.id ? 'the other programme' : found(TUE)]);
await closeSheets();

// 10. on the start date Progress counts week 1
A.go('progress'); A.refresh(); await sleep(300);
ok('progress_week_one_on_the_start_date', text(progScr + ' .screen-sub') === 'Week 1 of your plan', text(progScr + ' .screen-sub'));

const fails = Object.keys(R).filter(k => R[k] !== 'PASS');
return { pass: fails.length === 0, total: Object.keys(R).length, fails, results: R };
