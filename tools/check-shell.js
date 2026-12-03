/*
 * tools/check-shell.js - end-to-end check of the CaliLog shell and its shared helpers, in a real (headless) browser.
 * It is a tools/browser.js --eval script: it runs inside the page and returns { pass, total, fails, results }.
 *
 * Run (phone, then desktop; --strict also fails the run on any console error):
 *   node tools/browser.js index.html --strict --eval tools/check-shell.js
 *   node tools/browser.js index.html --strict --w 1280 --h 800 --eval tools/check-shell.js
 * Every run uses a throw-away browser profile (empty storage), so it never touches real data.
 *
 * Covers: tab navigation and scroll memory, opening / replacing / closing detail views and the browser Back button,
 * deep stacks (path -> exercise), CaliApp.fmt, cat, icon, actions(), an isolated broken view (error card), and the
 * shared helpers CaliApp.state / exercise / exercises / session.find, ensure, save, remove (section 13; it works on a
 * date 70 days ahead and cleans up after itself).
 * Needs the real Library and Skills screens (it taps their rows: [data-action="ex"], [data-id="planche"]) and the
 * Progress screen's "Total sessions" (or empty-state) text and the path page's "The ladder", so it only passes once js/screens/*.js are the final ones. See also
 * tools/test-logic.js (pure logic) and the header of js/app.js.
 */
const R = {};
const A = window.CaliApp;
const ok = (k, cond, info) => { R[k] = cond ? 'PASS' : 'FAIL' + (info !== undefined ? ' ' + JSON.stringify(info) : ''); };
const hashIs = h => location.hash === h;
const waitRoute = async h => { for (let i = 0; i < 50; i++) { if (location.hash === h && A.route()) return true; await sleep(40); } return false; };
await waitFor('[data-shell=tab].is-active', 5000);
const NAV = A.isDesktop() ? '.app-rail' : '.tabbar';
const GEAR = A.isDesktop() ? '.app-rail [data-shell="settings"]' : '.screen[data-screen="today"] [data-shell="settings"]';

// 1. nav clicks
click(NAV + ' [data-tab="library"]'); await sleep(150);
ok('nav_library', hashIs('#/library') && visible('.screen[data-screen="library"]') && !visible('.screen[data-screen="today"]') && $(NAV + ' [data-tab="library"]').classList.contains('is-active'), location.hash);
click(NAV + ' [data-tab="skills"]'); await sleep(150);
ok('nav_skills', hashIs('#/skills') && /Handstand push-up/.test(text('.screen[data-screen="skills"]')));
click(NAV + ' [data-tab="progress"]'); await sleep(150);
ok('nav_progress', hashIs('#/progress') && /Total sessions|Your progress will appear here/i.test(text('.screen[data-screen="progress"]')));

// 2. scroll memory per tab
click(NAV + ' [data-tab="library"]'); await sleep(150);
const lib = $('.screen[data-screen="library"]'); lib.scrollTop = 900; await sleep(50);
click(NAV + ' [data-tab="today"]'); await sleep(150);
click(NAV + ' [data-tab="library"]'); await sleep(150);
ok('scroll_kept', Math.abs($('.screen[data-screen="library"]').scrollTop - 900) < 2, $('.screen[data-screen="library"]').scrollTop);

// 3. open detail from a list row, then a second level, then back
click('.screen[data-screen="library"] [data-action="ex"][data-id="tuck-l-sit"]'); await sleep(200);
const libScroll = $('.screen[data-screen="library"]').scrollTop;
ok('open_detail', hashIs('#/library/exercise/tuck-l-sit') && visible('.detail-page') && text('.detail-page:not([hidden]) .detail-title') === 'Tuck L-sit', [location.hash, text('.detail-title')]);
ok('detail_starts_top', $('.detail-page:not([hidden]) .detail-scroll').scrollTop === 0);
ok('figure_shown', !!document.querySelector('.detail-page:not([hidden]) .fig-stage .fig-placeholder, .detail-page:not([hidden]) .fig-stage .cf-root'));
A.open('exercise', 'l-sit'); await sleep(200);
ok('open_second', hashIs('#/library/exercise/tuck-l-sit/exercise/l-sit') && $$('.detail-page').length === 2 && $$('.detail-page:not([hidden])').length === 1);
history.back(); await waitRoute('#/library/exercise/tuck-l-sit'); await sleep(100);
ok('history_back', hashIs('#/library/exercise/tuck-l-sit') && text('.detail-page:not([hidden]) .detail-title') === 'Tuck L-sit', location.hash);
click('.detail-page:not([hidden]) [data-shell="back"]'); await waitRoute('#/library'); await sleep(100);
ok('back_button', hashIs('#/library') && !visible('.detail-page'), location.hash);
ok('scroll_kept_after_detail', Math.abs($('.screen[data-screen="library"]').scrollTop - libScroll) < 2, [libScroll, $('.screen[data-screen="library"]').scrollTop]);
A.open('exercise', 'pull-up'); await sleep(150);
A.replace('exercise', 'chin-up'); await sleep(150);
ok('replace', hashIs('#/library/exercise/chin-up') && $$('.detail-page').length === 1, location.hash);
A.closeDetail(); await waitRoute('#/library'); await sleep(100);
ok('closeDetail', hashIs('#/library') && A.route().stack.length === 0, location.hash);

// 4. path -> exercise deep stack via skills
A.go('skills'); await sleep(150);
click('.screen[data-screen="skills"] [data-id="planche"]'); await sleep(200);
ok('path_view', hashIs('#/skills/path/planche') && /The ladder/.test(text('.detail-page:not([hidden])')));
click('.detail-page:not([hidden]) [data-action="ex"]'); await sleep(200);
ok('path_to_exercise', /^#\/skills\/path\/planche\/exercise\//.test(location.hash) && A.route().stack.length === 2, location.hash);

// 5. unknown route
location.hash = '#/nowhere/x'; await sleep(250);
ok('unknown_route', hashIs('#/today') && A.route().tab === 'today', location.hash);

// 6. programme switch in settings changes Today
A.go('today'); await sleep(150);
const before = text('.screen[data-screen="today"]');
click(GEAR); await sleep(250);
ok('settings_open', visible('.sheet') && /Sync with GitHub/.test(text('.sheet')) && /not medical advice/.test(text('.sheet')));
const other = A.store.data.plans.active === 'home' ? 'gym' : 'home';
click('.sheet [data-action="prog"][data-id="' + other + '"]'); await sleep(250);
const after = text('.screen[data-screen="today"]');
ok('programme_switch', A.store.data.plans.active === other && before !== after && (other === 'gym' ? /Calisthenics session/.test(after) : /Home week/i.test(after)), A.store.data.plans.active);
click('.sheet [data-action="prog"][data-id="' + (other === 'gym' ? 'home' : 'gym') + '"]'); await sleep(200);
ok('programme_back', A.store.data.plans.active !== other);
// theme from settings
click('.sheet [data-action="theme"][data-id="dawn"]'); await sleep(100);
ok('theme_dawn', document.documentElement.getAttribute('data-theme') === 'dawn' && localStorage.getItem('calilog_theme') === 'dawn' && getComputedStyle(document.body).backgroundColor === 'rgb(250, 246, 240)', getComputedStyle(document.body).backgroundColor);
click('.sheet [data-action="theme"][data-id="night"]'); await sleep(100);
ok('theme_night', !document.documentElement.hasAttribute('data-theme') && getComputedStyle(document.body).backgroundColor === 'rgb(6, 7, 13)');
// token is never shown; Escape closes
ok('token_blank', $('.sheet [data-ref="token"]').value === '' && $('.sheet [data-ref="token"]').type === 'password');
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(250);
ok('escape_closes_sheet', !$('.sheet-layer'));

// 7. confirm and pick
let p = A.confirm({ title: 'Delete this set?', text: 'You can not undo this.', ok: 'Delete', danger: true }); await sleep(150);
ok('confirm_shows', /Delete this set\?/.test(text('.sheet')) && $('.sheet-btn.is-danger') !== null);
click('.sheet-btn.is-danger'); ok('confirm_true', (await p) === true);
await sleep(250);
p = A.confirm({ title: 'Again?' }); await sleep(120);
click('.sheet-backdrop'); ok('confirm_dismiss_false', (await p) === false);
await sleep(250);
p = A.pick({ title: 'RIR', options: [{ value: 0, label: '0' }, { value: 2, label: '2' }], value: 0 }); await sleep(120);
click('.sheet [data-pick="1"]'); ok('pick_value', (await p) === 2);
await sleep(250);

// 8. toast
A.toast('Saved <b>bold</b>'); await sleep(80);
ok('toast_escaped', text('.toast') === 'Saved <b>bold</b>' && !$('.toast b'));

// 9. rest timer 3 s
A.timer.rest(3, { label: 'Pike push-up' }); await sleep(200);
const rs = A.timer.restState();
ok('rest_running', rs.running && rs.remaining >= 2 && rs.remaining <= 3 && visible('.restbar') && document.documentElement.classList.contains('rest-on'), rs);
click('.restbar [data-rest="plus"]'); await sleep(50);
ok('rest_plus', A.timer.restState().remaining >= 17, A.timer.restState());
click('.restbar [data-rest="minus"]'); await sleep(50);
ok('rest_minus', A.timer.restState().remaining <= 3, A.timer.restState());
A.go('library'); await sleep(150);
ok('rest_survives_tab', visible('.restbar') && A.timer.restState().running);
await sleep(3200);
ok('rest_go', !A.timer.restState().running && $('.restbar').classList.contains('is-go') && /Go/.test(text('.restbar-time')), text('.restbar'));
await sleep(2300);
ok('rest_hidden', !visible('.restbar') && !document.documentElement.classList.contains('rest-on'));

// 10. hold stopwatch
const hp = A.timer.hold({ label: 'Tuck L-sit', targetSec: 2 }); await sleep(300);
ok('hold_getset', visible('.hold') && $('.hold').classList.contains('is-getset'));
await sleep(5000);
ok('hold_reached', $('.hold').classList.contains('is-reached'), text('.hold-readout'));
click('.hold [data-hold="stop"]');
const hr = await hp;
ok('hold_result', hr && hr.elapsed >= 2 && hr.elapsed <= 3 && !$('.hold'), hr);
const hp2 = A.timer.hold({ label: 'x' }); await sleep(200);
click('.hold [data-hold="cancel"]');
ok('hold_cancel_null', (await hp2) === null);

// 11. escaping helpers
const s = String(A.html`<p>${'<script>alert(1)</script>'}</p>${A.raw('<i>ok</i>')}${[1, '<b>', null, false]}${undefined}`);
ok('html_escapes', s === '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><i>ok</i>1&lt;b&gt;', s);
ok('esc', A.esc(`<a href="x">'&'</a>`) === '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
ok('fmt', A.fmt.range([10, 20], 'sec') === '10–20 s' && A.fmt.range([8, 8], 'reps') === '8 reps' && A.fmt.range([8, 12], 'reps', true) === '8–12 each side' &&
  A.fmt.range([20, 30], 'min') === '20–30 min' && A.fmt.value(12, 'reps') === '12 reps' && A.fmt.value(18, 'sec') === '18 s' && A.fmt.clock(75) === '1:15' &&
  A.fmt.sets([5, 5]) === '5' && A.fmt.sets([4, 5]) === '4–5' && A.fmt.rir(2) === '2' && A.fmt.rir(4) === '4+' && A.fmt.date(A.today(), 'rel') === 'Today' &&
  A.fmt.date('2026-12-07', 'short') === 'Mon 7 Dec' && A.fmt.date('2026-12-07', 'long') === 'Monday 7 December');
ok('cat', A.cat('tuck-l-sit').id === 'skill' && A.cat('pull-up').color === 'var(--c-pull)' && A.cat('nope').id === 'other');
ok('icons', ['today','skills','library','progress','settings','back','close','chevron','plus','minus','check','play','pause','timer','stopwatch','info','swap','trash','more','edit','alert','flame','sync','search','calendar','target','arrow-up','arrow-down','undo','note'].every(n => /<path|<circle|<rect/.test(String(A.icon(n)))));

// 12. actions helper + broken screen isolation
const box = document.createElement('div'); box.innerHTML = '<button data-action="a"><span id="inner">x</span></button>'; document.body.appendChild(box);
let hit = 0; A.actions(box, { a: () => { hit++; } }); A.actions(box, { a: () => { hit += 10; } });
$('#inner').click(); ok('actions_replace', hit === 10, hit); box.remove();
const origErr = console.error; let errs = 0; console.error = () => { errs++; };
A.registerView('boom', { title: () => 'Boom', render() { throw new Error('kaboom'); } });
A.open('boom', '1'); await sleep(200);
ok('view_error_card', /could not be shown/.test(text('.detail-page:not([hidden])')) && /kaboom/.test(text('.detail-page:not([hidden])')) && (A.isDesktop() ? visible(NAV) : visible('.detail-page:not([hidden]) .detail-head') && !visible('.tabbar')));
A.back(); await sleep(250);
console.error = origErr; ok('view_error_logged', errs >= 1, errs);

// 13. shared helpers (CaliApp.state / exercise / exercises / session.*), on a date far in the future so that the
//     real screens never touch it. Everything created here is removed again at the end.
const GS = A.store, GL = A.logic;
ok('helpers_exist', typeof A.exercise === 'function' && typeof A.exercises === 'function' && !!A.state && 'todayDate' in A.state &&
  ['find', 'ensure', 'save', 'remove'].every(k => typeof A.session[k] === 'function'));
ok('exercise_library', A.exercise('pull-up') === A.lib.exercise('pull-up') && A.exercise('nope') === null && A.exercise('') === null);
const cx = GS.upsert('custom', { id: 'c-glue', name: 'Glue curl', unit: 'sec', perSide: true, category: 'pull' });
const ce = A.exercise('c-glue');
ok('exercise_custom', !!ce && ce.custom === true && ce.kind === 'work' && ce.unit === 'sec' && ce.perSide === true && ce.level === 1 &&
  JSON.stringify(ce.dosage.range) === '[20,30]' && ce.prev === null && ce.safety === null && Array.isArray(ce.cues) && A.cat(ce).id === 'pull', ce);
const all = A.exercises(), libOnly = A.exercises({ includeCustom: false });
ok('exercises_list', libOnly.length === A.lib.EXERCISES.length && all.length === libOnly.length + GS.custom().length && all[all.length - 1].id === 'c-glue');
GS.remove('custom', 'c-glue');
ok('exercise_custom_gone', A.exercise('c-glue') === null);

const gd = GL.addDays(A.today(), 70);
const gday = GL.dayFor(GS.data.plans, gd);
const gHas = !!(gday && gday.day.items.length);
const so0 = GS.data.settings.startedOn;
ok('session_none_first', A.session.find(gd) === null && A.session.find('not-a-date') === null);
const g1 = A.session.ensure(gd);
ok('session_ensure_creates_one', GS.sessions().filter(s => s.date === gd).length === 1 && g1.date === gd && g1.id === GS.get('sessions', g1.id).id &&
  (gHas ? g1.dayId === gday.day.id : g1.dayId === null));
ok('session_ensure_same', A.session.ensure(gd).id === g1.id && GS.sessions().filter(s => s.date === gd).length === 1);
// an empty session does not start week 1; one with something in it does (then put things back)
const soEmpty = GS.data.settings.startedOn === so0;
const soStamp = GS.data.settings.updatedAt;
g1.note = 'check';
A.session.save(g1);
const soSet = typeof GS.data.settings.startedOn === 'string' && GS.data.settings.startedOn <= gd;
// the app filled the date in by itself: that is no edit, so the settings must not claim to be newer than they were
// (a start date typed on the other device has to win over it, whenever it was typed)
const soQuiet = GS.data.settings.updatedAt === soStamp;
g1.note = '';
A.session.save(g1);
if (so0 === undefined) { delete GS.data.settings.startedOn; GS.save('settings'); }
ok('session_started_on', soEmpty && soSet, [so0, soEmpty, soSet]);
ok('session_started_on_is_filled_in_not_typed', soSet && soQuiet, [soStamp, GS.data.settings.updatedAt]);
if (gHas) {
  const before = g1.items.length;
  const added = GL.addItem(GS.data.plans, GS.data.plans.active, gday.day.id, 'dip');
  GS.save('plans');
  const g2 = A.session.find(gd);
  ok('session_sync_adds_slot', !!g2 && g2.id === g1.id && g2.items.length === before + 1 && g2.items.some(i => i.slot === added.slot) &&
    GS.get('sessions', g1.id).items.length === before + 1);
  GL.removeItem(GS.data.plans, added.slot);
  GS.save('plans');
  ok('session_sync_removes_slot', A.session.find(gd).items.length === before);
}
const restore = A.session.remove(g1.id);
ok('session_remove', A.session.find(gd) === null && typeof restore === 'function');
const back = restore();
ok('session_restore', !!back && back.id === g1.id && A.session.find(gd) && A.session.find(gd).id === g1.id);
A.session.remove(g1.id);
ok('session_remove_unknown', typeof A.session.remove('nope') === 'function' && A.session.remove('nope')() === null);

const fails = Object.keys(R).filter(k => R[k] !== 'PASS');
return { pass: fails.length === 0, total: Object.keys(R).length, fails, results: R };
