/*
 * js/screens/progress.js  ->  window.CaliProgress       The Progress tab and the 'session' detail view.
 * Classic script, one IIFE. Needs CaliApp, CaliLogic, CaliStore, CaliLib and CaliCharts (js/charts.js) loaded first.
 * Styles: css/progress.css (every selector is scoped under .prog-root, .prog-view or .prog-pane).
 *
 * WHAT IT SHOWS
 *   Progress tab (registerScreen 'progress'), top to bottom:
 *     header with "Week N of your plan" (CaliLogic.weekNumber) or a prompt that the count starts with the first session;
 *     four stats (sessions this week of the number planned, last 28 days, weeks in a row, total) from CaliLogic.weekOf and
 *     CaliLogic.consistency; with no sessions at all a friendly empty state (button to the Today tab) replaces them;
 *     a Monday-first month calendar (CaliLogic.month): a mark on each day with a counted session, coloured by the day's
 *     type (skill blue, strength accent, mobility teal, anything else grey; hollow = not finished), today ringed,
 *     previous / next month and a Today shortcut. Tap a day with one session to open it, with several to pick one, a past
 *     day without one offers "Log this day" (CaliApp.showDay(date)), future days are inert;
 *     "Your goals": every library exercise with a goalPhase, grouped Weeks 1-4, 1-8, 5-8, 5-12+, 9-12+, Later, the phases
 *     that include the current plan week marked "Now", each row thumbnail, name, best / goal with units, progress bar and
 *     a tick when reached (settings.goals overrides are honoured through CaliLogic.goalFor); below them a collapsed list
 *     of other exercises that have history and a goal;
 *     "Trends": chips for every exercise with history (most recently logged first, the first is the default), a
 *     CaliCharts.line of the best set per session with the goal line, and best / latest / sessions / average RIR;
 *     "Recent sessions": the latest ten (newest first), "Show all" extends the list.
 *   Desktop empty detail pane (emptyDetail): the latest session's summary, or the empty-state text.
 *   'session' view (registerView 'session', id = session id): date, title, programme, start / finish / duration, stats,
 *     each item (thumbnail opening the exercise view, target, sets as "12 reps at RIR 2" chips: done solid, unfinished
 *     faint, pain mark, note), routines and drills ticked, the session note, "Edit this session" (CaliApp.showDay(the
 *     session's date, its id), so Today shows that very session) and "Delete session" (CaliApp.confirm with danger, CaliApp.session.remove,
 *     back out, a toast with Undo that calls the restore function). A missing id shows "This session no longer exists".
 *
 * CONVENTIONS
 *   - Only a session that is live and not CaliLogic.isEmpty counts (same rule as CaliLogic.weekOf / month / consistency).
 *   - Nothing is cached between renders: data is read fresh on every paint. The only module state is UI state (calendar
 *     month, chosen exercise, "show all", "other exercises" open); it is lost on reload on purpose.
 *   - Changing the calendar month, the trend exercise or a list toggle repaints only that section (data-sec) and puts
 *     focus back on the control, so the page does not jump.
 *   - Other screens may call CaliApp.open('session', id). window.CaliProgress = { open(id) } is a small convenience.
 */
(function () {
  'use strict';
  const A = window.CaliApp;
  const { html, fmt, icon, raw } = A;
  const G = () => A.logic;
  const S = () => A.store;

  const PHASE_ORDER = ['Weeks 1–4', 'Weeks 1–8', 'Weeks 5–8', 'Weeks 5–12+', 'Weeks 9–12+', 'Later'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const RECENT_N = 10;

  /* UI state only (never data) */
  const ui = { cal: null /* { y, m } or null = follow today's month */, trend: null, showAll: false, othersOpen: false };
  let root = null; /* the persistent .screen-body, set on every render */

  /* ------------------------------------------------------------------ data helpers (always fresh) */
  function snapshot() {
    const store = S();
    const all = store.sessions();
    const counted = all.filter(s => !G().isEmpty(s));
    const plans = store.data.plans;
    const settings = store.data.settings;
    const today = A.today();
    return { all, counted, plans, settings, today };
  }
  function planDay(plans, s) {
    const p = G().programme(plans, s.programmeId);
    if (!p || !Array.isArray(p.days)) return null;
    return p.days.find(d => d && d.id === s.dayId) || null;
  }
  function typeOf(plans, s) {
    const d = planDay(plans, s);
    const t = d && d.type;
    return t === 'skill' || t === 'strength' || t === 'mobility' ? t : 'other';
  }
  function newestFirst(a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  }
  function shortDate(date) { return fmt.date(date, 'short').replace(/^\w{3} /, ''); }
  function clockTime(ms) {
    try { return new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }); } catch (e) { return ''; }
  }
  function unitOf(ex) { return ex && ex.unit === 'sec' ? 'sec' : 'reps'; }
  function plural(n, one, many) { return n === 1 ? one : many; }
  function pctNum(x) { return Math.max(0, Math.min(100, Math.round(x * 100))); }
  function painAny(s) { return (s.items || []).some(it => it && it.pain === true); }

  /* exercises with at least one done set that has a value, most recently logged first */
  function loggedExercises(snap) {
    const last = {};
    snap.all.forEach((s, idx) => {
      (s.items || []).forEach(it => {
        if (!it || typeof it.exerciseId !== 'string') return;
        if ((it.sets || []).some(r => r && r.done === true && Number.isFinite(r.value) && r.value > 0)) last[it.exerciseId] = idx;
      });
    });
    return Object.keys(last).filter(id => A.exercise(id)).sort((a, b) => last[b] - last[a]);
  }

  function phaseWeeks(label) {
    const m = /Weeks\s+(\d+)\s*[–-]\s*(\d+)(\+)?/.exec(label || '');
    return m ? { lo: +m[1], hi: m[3] ? Infinity : +m[2] } : null;
  }

  /* ------------------------------------------------------------------ sections (each returns markup or '') */
  function secStats(snap) {
    if (!snap.counted.length) return '';
    const c = G().consistency(snap.all, snap.today);
    const wk = G().weekOf(snap.all, snap.plans, snap.today, { since: snap.settings.startedOn });
    const stat = (value, unit, label) => html`<div class="stat"><span class="stat-value">${value}${unit ? html`<span class="stat-unit">${unit}</span>` : ''}</span><span class="stat-label">${label}</span></div>`;
    return html`<div class="stats prog-stats">
      ${stat(c.thisWeek, wk.planned && c.thisWeek <= wk.planned ? 'of ' + wk.planned : '', 'This week')}
      ${stat(c.last28, '', 'Last 28 days')}
      ${stat(c.weeksInARow, '', 'Weeks in a row')}
      ${stat(c.total, '', 'Total sessions')}
    </div>`;
  }

  function secEmpty(snap) {
    if (snap.counted.length) return '';
    return html`<div class="card prog-empty"><div class="empty">
      <div class="empty-icon">${icon('progress', 26)}</div>
      <p class="empty-title">Your progress will appear here</p>
      <p class="empty-text">Log your first session on the Today tab: the sets you finish, how hard they felt (RIR, the reps you had left) and any notes. After that this page shows your week, a calendar, your best sets and trends.</p>
      <button type="button" class="btn btn-primary" data-action="go-today">${icon('today', 18)} Go to Today</button>
    </div></div>`;
  }

  function calView(snap) {
    const t = snap.today;
    const cur = { y: +t.slice(0, 4), m: +t.slice(5, 7) - 1 };
    return ui.cal ? { y: ui.cal.y, m: ui.cal.m, isCurrent: ui.cal.y === cur.y && ui.cal.m === cur.m } : { y: cur.y, m: cur.m, isCurrent: true };
  }

  function secCal(snap) {
    const v = calView(snap);
    const weeks = G().month(snap.all, v.y, v.m);
    const byDate = {};
    snap.counted.forEach(s => { (byDate[s.date] = byDate[s.date] || []).push(s); });
    Object.keys(byDate).forEach(k => byDate[k].sort((a, b) => (a.startedAt || a.updatedAt || 0) - (b.startedAt || b.updatedAt || 0)));
    let inMonth = 0;
    const cells = weeks.map(week => week.map(d => {
      const list = byDate[d.date] || [];
      if (d.inMonth) inMonth += list.length;
      const day = +d.date.slice(8);
      const isToday = d.date === snap.today;
      const future = d.date > snap.today;
      const cls = 'prog-day' + (d.inMonth ? '' : ' is-out') + (list.length ? ' has-s prog-t-' + typeOf(snap.plans, list[0]) : '') + (isToday ? ' is-today' : '') + (future ? ' is-future' : '');
      const dots = list.slice(0, 3).map(s => html`<i class="prog-dot prog-t-${typeOf(snap.plans, s)}${s.finishedAt ? '' : ' is-hollow'}"></i>`);
      const names = list.map(s => s.title).join(', ');
      const label = fmt.date(d.date, 'long') + (isToday ? ' (today)' : '') + (list.length ? ': ' + list.length + ' ' + plural(list.length, 'session', 'sessions') + ', ' + names : future ? '' : ': nothing logged');
      const inner = html`<span class="prog-day-n">${day}</span><span class="prog-dots" aria-hidden="true">${dots}</span>`;
      if (future) return html`<span class="${cls}" role="img" aria-label="${label}">${inner}</span>`;
      return html`<button type="button" class="${cls}" data-action="day" data-date="${d.date}" aria-label="${label}">${inner}</button>`;
    }));
    const monthName = MONTHS[v.m] + (String(v.y) !== snap.today.slice(0, 4) ? ' ' + v.y : '');
    return html`<div class="card prog-cal">
      <div class="prog-cal-head">
        <div class="prog-cal-title"><h2 class="card-heading" aria-live="polite">${MONTHS[v.m]} ${v.y}</h2><p class="card-sub">${inMonth ? inMonth + ' ' + plural(inMonth, 'session', 'sessions') + ' in ' + monthName : 'Nothing logged in ' + monthName}</p></div>
        <div class="prog-cal-nav">
          ${v.isCurrent ? '' : html`<button type="button" class="btn btn-secondary btn-sm" data-action="month-today">Today</button>`}
          <button type="button" class="icon-btn is-filled" data-action="month-prev" aria-label="Previous month">${icon('back', 20)}</button>
          <button type="button" class="icon-btn is-filled" data-action="month-next" aria-label="Next month">${icon('chevron', 20)}</button>
        </div>
      </div>
      <div class="prog-cal-grid" role="group" aria-label="${MONTHS[v.m]} ${v.y}">
        <div class="prog-cal-dow" aria-hidden="true">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => html`<span>${x}</span>`)}</div>
        ${cells.map(row => html`<div class="prog-cal-row">${row}</div>`)}
      </div>
      <ul class="prog-legend" aria-label="Key">
        <li><i class="prog-dot prog-t-skill"></i>Skill</li><li><i class="prog-dot prog-t-strength"></i>Strength</li>
        <li><i class="prog-dot prog-t-mobility"></i>Mobility</li><li><i class="prog-dot prog-t-other"></i>Other</li>
        <li><i class="prog-dot prog-t-other is-hollow"></i>Not finished</li>
      </ul>
    </div>`;
  }

  function goalRow(snap, ex, bests) {
    const goal = G().goalFor(snap.settings, ex.id);
    const b = bests[ex.id] ? bests[ex.id].value : null;
    const reached = goal !== null && b !== null && b >= goal;
    const pct = goal && b !== null ? Math.min(1, b / goal) : 0;
    const u = unitOf(ex);
    const sub = (b === null ? 'No best yet' : 'Best ' + fmt.value(b, u)) + ' · goal ' + fmt.value(goal, u);
    return html`<button type="button" class="list-row prog-goal${reached ? ' is-reached' : ''}" data-action="open-ex" data-id="${ex.id}">
      <span class="list-row-lead plain">${A.figure.thumb(ex.id, { size: 48 })}</span>
      <span class="list-row-main">
        <span class="list-row-title prog-goal-name">${ex.name}${reached ? html`<span class="prog-tick" role="img" aria-label="Goal reached">${icon('check', 14)}</span>` : ''}</span>
        <span class="list-row-sub">${sub}</span>
        <span class="bar bar-sm${reached ? ' teal' : ''}" role="progressbar" aria-label="${ex.name} progress to goal" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pctNum(pct)}"><span class="bar-fill" style="--p:${pctNum(pct)}%"></span></span>
      </span>
      <span class="list-row-chev">${icon('chevron', 18)}</span>
    </button>`;
  }

  function secGoals(snap) {
    const bests = G().bests(snap.all);
    const lib = A.lib.EXERCISES.filter(e => e.goalPhase && G().goalFor(snap.settings, e.id) !== null);
    const groups = {};
    lib.forEach(e => {
      const key = PHASE_ORDER.find(p => e.goalPhase === p || (p === 'Later' && e.goalPhase.indexOf('Later') === 0)) || e.goalPhase;
      (groups[key] = groups[key] || { label: e.goalPhase, list: [] }).list.push(e);
    });
    const order = PHASE_ORDER.filter(k => groups[k]).concat(Object.keys(groups).filter(k => PHASE_ORDER.indexOf(k) < 0));
    const week = G().weekNumber(snap.settings, snap.today);
    let reachedAll = 0;
    const cards = order.map(k => {
      const g = groups[k];
      const reached = g.list.filter(e => { const b = bests[e.id]; const goal = G().goalFor(snap.settings, e.id); return b && b.value >= goal; }).length;
      reachedAll += reached;
      const pw = phaseWeeks(g.label);
      const now = week !== null && pw && week >= pw.lo && week <= pw.hi;
      return html`<section class="card card-flush prog-phase${now ? ' is-now' : ''}" aria-label="${g.label}">
        <div class="prog-phase-head"><h3 class="prog-phase-name">${g.label}</h3>${now ? html`<span class="badge badge-accent">Now</span>` : ''}<span class="prog-phase-count">${reached} of ${g.list.length} reached</span></div>
        <div class="list-inset">${g.list.map(e => goalRow(snap, e, bests))}</div>
      </section>`;
    });
    const libIds = new Set(lib.map(e => e.id));
    const others = Object.keys(bests).filter(id => !libIds.has(id) && A.exercise(id) && G().goalFor(snap.settings, id) !== null)
      .map(id => A.exercise(id)).sort((a, b) => a.name.localeCompare(b.name));
    return html`<h2 class="section-title">Your goals <span class="section-title-aside">${reachedAll} of ${lib.length} reached</span></h2>
      <p class="prog-hint">Best single set so far against the target you set. Each bar fills as you get closer.</p>
      ${cards}
      ${others.length ? html`<div class="prog-others">
        <button type="button" class="prog-others-btn" data-action="toggle-others" aria-expanded="${ui.othersOpen ? 'true' : 'false'}">
          <span>Other exercises you have logged <span class="prog-count">${others.length}</span></span>${icon(ui.othersOpen ? 'arrow-up' : 'chevron-down', 18)}
        </button>
        ${ui.othersOpen ? html`<div class="card card-flush"><div class="list-inset">${others.map(e => goalRow(snap, e, bests))}</div></div>` : ''}
      </div>` : ''}`;
  }

  function secTrend(snap) {
    if (!snap.counted.length) return '';
    const ids = loggedExercises(snap);
    if (!ids.length) return html`<h2 class="section-title">Trends</h2><div class="card"><p class="muted">Trends need at least one finished set with a number in it. Log a set and tick it done, and your best set per session is charted here.</p></div>`;
    const id = ids.indexOf(ui.trend) >= 0 ? ui.trend : ids[0];
    const ex = A.exercise(id);
    const u = unitOf(ex);
    const hist = G().history(snap.all, id); /* newest first */
    const asc = hist.slice().reverse();
    const crossYear = asc.length > 0 && asc[0].date.slice(0, 4) !== asc[asc.length - 1].date.slice(0, 4);
    const pts = asc.map(h => ({ label: shortDate(h.date) + (crossYear ? ' ' + h.date.slice(2, 4) : ''), value: h.best, note: h.pain ? 'Pain flagged' : (h.note || undefined) }));
    const goal = G().goalFor(snap.settings, id);
    const chart = pts.length >= 2
      ? CaliCharts.line(pts, { unit: u === 'sec' ? 's' : 'reps', goal: goal || undefined, height: 150 })
      : '';
    const rirs = hist.map(h => h.avgRir).filter(x => x !== null);
    const avgRir = rirs.length ? Math.round(rirs.reduce((a, b) => a + b, 0) / rirs.length * 10) / 10 : null;
    const best = Math.max.apply(null, hist.map(h => h.best));
    /* a value like "15 s" or "12 reps": the number in the display font, the unit in the body font (not capitalised) */
    const mini = (label, value) => {
      const m = /^(\S+) (.+)$/.exec(String(value));
      return html`<div class="prog-mini"><span class="prog-mini-v">${m ? m[1] : value}${m ? html`<span class="prog-mini-u">${m[2]}</span>` : ''}</span><span class="prog-mini-l">${label}</span></div>`;
    };
    return html`<h2 class="section-title">Trends</h2>
      <div class="card prog-trend stack">
        <div class="chip-group scroll prog-chooser" role="group" aria-label="Choose an exercise">
          ${ids.map(x => html`<button type="button" class="chip chip-sm" data-action="trend" data-id="${x}" aria-pressed="${x === id ? 'true' : 'false'}">${A.exercise(x).name}</button>`)}
        </div>
        <div class="row-between">
          <div class="grow"><div class="card-heading">${ex.name}</div><p class="card-sub">Best set in each session${goal ? ', with your goal of ' + fmt.value(goal, u) : ''}</p></div>
          <button type="button" class="btn btn-plain btn-sm" data-action="open-ex" data-id="${id}">How to do it ${icon('chevron', 16)}</button>
        </div>
        ${chart ? raw(chart) : html`<p class="prog-quiet">${pts.length === 1 ? 'One session logged so far. Log this move once more and the line appears.' : 'Not enough sessions to draw a line yet.'}</p>`}
        <div class="prog-minis">${mini('Best', fmt.value(best, u))}${mini('Latest', fmt.value(hist[0].best, u))}${mini('Sessions', hist.length)}${mini('Average RIR', avgRir === null ? '–' : fmt.rir(avgRir))}</div>
        <p class="prog-hint">RIR is reps in reserve: how many more good reps you had left when you stopped. Lower means you pushed closer to your limit.</p>
      </div>`;
  }

  function secRecent(snap) {
    if (!snap.counted.length) return '';
    const list = snap.counted.slice().sort(newestFirst);
    const shown = ui.showAll ? list : list.slice(0, RECENT_N);
    const rows = shown.map(s => {
      const d = planDay(snap.plans, s);
      const st = G().sessionStats(s, d || undefined);
      const t = typeOf(snap.plans, s);
      const parts = fmt.date(s.date, 'short').split(' ');
      const meta = [fmt.date(s.date, 'rel'), st.setsLogged + ' ' + plural(st.setsLogged, 'set', 'sets') + ' done'];
      if (st.durationMin !== null) meta.push(st.durationMin + ' min');
      if (!s.finishedAt) meta.push('Not finished');
      return html`<button type="button" class="list-row prog-recent" data-action="open-session" data-id="${s.id}">
        <span class="prog-datetile prog-t-${t}"><span class="prog-datetile-w">${parts[0]}</span><span class="prog-datetile-d">${parts[1]}</span></span>
        <span class="list-row-main"><span class="list-row-title">${s.title}</span><span class="list-row-sub"><span class="meta">${meta.map(m => html`<span>${m}</span>`)}</span></span></span>
        ${painAny(s) ? html`<span class="badge badge-warn prog-pain">${icon('alert', 12)}Pain</span>` : ''}
        <span class="list-row-chev">${icon('chevron', 18)}</span>
      </button>`;
    });
    return html`<h2 class="section-title">Recent sessions <span class="section-title-aside">${list.length} ${plural(list.length, 'session', 'sessions')} in all</span></h2>
      <div class="list">${rows}</div>
      ${list.length > RECENT_N ? html`<button type="button" class="btn btn-secondary btn-block" data-action="show-all" aria-expanded="${ui.showAll ? 'true' : 'false'}">${ui.showAll ? 'Show fewer' : 'Show all ' + list.length}</button>` : ''}`;
  }

  const SECTIONS = [['stats', secStats], ['empty', secEmpty], ['cal', secCal], ['goals', secGoals], ['trend', secTrend], ['recent', secRecent]];
  /* a first-time user sees the goals before an empty calendar */
  function sectionOrder(hasSessions) {
    const names = hasSessions ? ['stats', 'empty', 'cal', 'goals', 'trend', 'recent'] : ['empty', 'goals', 'cal'];
    return names.map(n => SECTIONS.find(x => x[0] === n));
  }

  /* repaint one section and keep keyboard focus on the same control */
  function paint(name) {
    if (!root) return;
    const host = root.querySelector('[data-sec="' + name + '"]');
    const def = SECTIONS.find(x => x[0] === name);
    if (!host || !def) return;
    const ae = document.activeElement;
    let again = null;
    if (ae && host.contains(ae)) again = { action: ae.getAttribute('data-action'), id: ae.getAttribute('data-id'), date: ae.getAttribute('data-date') };
    A.figure.cleanup(host);
    host.innerHTML = String(def[1](snapshot()));
    if (again && again.action) {
      let sel = '[data-action="' + again.action + '"]';
      if (again.id) sel += '[data-id="' + CSS.escape(again.id) + '"]';
      if (again.date) sel += '[data-date="' + again.date + '"]';
      const el = host.querySelector(sel) || host.querySelector('[data-action="' + again.action + '"]');
      if (el) el.focus({ preventScroll: true });
    }
  }

  /* ------------------------------------------------------------------ actions */
  function shiftMonth(delta) {
    const v = calView(snapshot());
    let m = v.m + delta, y = v.y;
    while (m < 0) { m += 12; y--; }
    while (m > 11) { m -= 12; y++; }
    ui.cal = { y, m };
    paint('cal');
  }

  async function onDay(date) {
    const snap = snapshot();
    const list = snap.counted.filter(s => s.date === date).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    if (list.length === 1) { A.open('session', list[0].id); return; }
    if (list.length > 1) {
      const id = await A.pick({
        title: fmt.date(date, 'long'), sub: 'Which session do you want to open?',
        options: list.map(s => ({ value: s.id, label: s.title, sub: (s.finishedAt ? 'Finished' : 'Not finished') + (s.startedAt ? ' · started ' + clockTime(s.startedAt) : '') }))
      });
      if (id) A.open('session', id);
      return;
    }
    if (date > snap.today) return;
    if (date === snap.today) { A.showDay(null); return; }
    A.sheet({
      title: fmt.date(date, 'long'), sub: 'Nothing is logged on this day.',
      body: html`<p class="muted">Log what you did and it will count towards that week.</p>`,
      actions: [
        { label: 'Log this day', kind: 'primary', onTap() { A.showDay(date); } },
        { label: 'Cancel', kind: 'plain' }
      ]
    });
  }

  const handlers = {
    'go-today'() { A.showDay(null); },
    'month-prev'() { shiftMonth(-1); },
    'month-next'() { shiftMonth(1); },
    'month-today'() { ui.cal = null; paint('cal'); },
    day(el) { return onDay(el.getAttribute('data-date')); },
    'open-ex'(el) { A.open('exercise', el.getAttribute('data-id')); },
    'open-session'(el) { A.open('session', el.getAttribute('data-id')); },
    trend(el) { ui.trend = el.getAttribute('data-id'); paint('trend'); },
    'show-all'() { ui.showAll = !ui.showAll; paint('recent'); },
    'toggle-others'() { ui.othersOpen = !ui.othersOpen; paint('goals'); }
  };

  /* ------------------------------------------------------------------ the tab */
  function render(el, ctx) {
    root = el;
    A.actions(el, handlers);
    const snap = snapshot();
    const wn = G().weekNumber(snap.settings, ctx.today);
    /* a start date that is still to come: say when the plan starts, not that it waits for a first session */
    const so = snap.settings ? snap.settings.startedOn : null;
    const ahead = wn === null && (G().daysBetween(ctx.today, so) || 0) > 0;
    const sub = wn !== null ? 'Week ' + wn + ' of your plan'
      : ahead ? 'Your plan starts on ' + fmt.date(so, 'long')
        : 'Your week count starts with your first logged session';
    el.innerHTML = String(html`<div class="prog-root">${A.header('Progress', sub)}${sectionOrder(snap.counted.length > 0).map(([name, fn]) => html`<div class="prog-sec" data-sec="${name}">${fn(snap)}</div>`)}</div>`);
  }

  function emptyDetail(el) {
    const snap = snapshot();
    const last = snap.counted.slice().sort(newestFirst)[0];
    A.actions(el, {
      'go-today'() { A.showDay(null); },
      'open-session'(b) { A.open('session', b.getAttribute('data-id')); }
    });
    if (!last) {
      el.innerHTML = String(html`<div class="prog-pane"><div class="prog-pane-empty">${icon('progress', 30)}<p class="prog-pane-title">No sessions yet</p><p>Your sessions will appear here once you log them. Start with the Today tab.</p><button type="button" class="btn btn-secondary btn-sm" data-action="go-today">Go to Today</button></div></div>`);
      return;
    }
    const d = planDay(snap.plans, last);
    const st = G().sessionStats(last, d || undefined);
    el.innerHTML = String(html`<div class="prog-pane"><div class="card prog-pane-card stack">
      <div class="card-title">Latest session</div>
      <div><div class="card-heading">${last.title}</div><p class="card-sub">${fmt.date(last.date, 'long')}</p></div>
      <div class="prog-minis">
        <div class="prog-mini"><span class="prog-mini-v">${st.setsLogged}</span><span class="prog-mini-l">Sets done</span></div>
        <div class="prog-mini"><span class="prog-mini-v">${st.itemsDone}/${st.itemsTotal}</span><span class="prog-mini-l">Moves done</span></div>
        <div class="prog-mini"><span class="prog-mini-v">${st.durationMin !== null ? st.durationMin : '–'}</span><span class="prog-mini-l">Minutes</span></div>
      </div>
      <button type="button" class="btn btn-secondary btn-block" data-action="open-session" data-id="${last.id}">Open this session ${icon('chevron', 16)}</button>
    </div><p class="prog-hint center">Pick a day, a goal or a session on the left to see it here.</p></div>`);
  }

  A.registerScreen('progress', { render, emptyDetail });

  /* ------------------------------------------------------------------ the 'session' view */
  function targetLine(t) {
    if (!t) return '';
    const bits = [];
    if (t.sets != null) { const n = fmt.sets(t.sets); bits.push(n + ' ' + (n === '1' ? 'set' : 'sets')); }
    if (t.range != null) bits.push(fmt.range(t.range, t.unit, t.perSide));
    if (t.rir != null) bits.push('RIR ' + fmt.rir(t.rir));
    return bits.join(' · ');
  }

  function setChip(row, i, unit) {
    const done = !!(row && row.done === true);
    const has = row && row.value != null && Number.isFinite(row.value);
    const text = has ? fmt.value(row.value, unit) : 'Not done';
    const rir = done && row.rir != null && Number.isFinite(row.rir) ? ' at RIR ' + fmt.rir(row.rir) : '';
    return html`<li class="prog-set ${done ? 'is-done' : 'is-todo'}"><span class="prog-set-n">${i + 1}</span><span>${text}${rir}</span>${done ? '' : html`<span class="sr-only"> (not done)</span>`}</li>`;
  }

  function itemCard(it) {
    const ex = A.exercise(it.exerciseId);
    const unit = it.target && it.target.unit ? it.target.unit : unitOf(ex);
    const name = ex ? ex.name : 'Unknown exercise';
    const sets = Array.isArray(it.sets) ? it.sets : [];
    const tl = targetLine(it.target);
    const head = html`<span class="list-row-lead plain">${A.figure.thumb(it.exerciseId, { size: 48 })}</span>
      <span class="list-row-main"><span class="list-row-title">${name}</span>${tl ? html`<span class="list-row-sub">Target ${tl}</span>` : ''}</span>${ex ? html`<span class="list-row-chev">${icon('chevron', 18)}</span>` : ''}`;
    return html`<section class="card prog-item${it.skipped ? ' is-skipped' : ''}">
      ${ex ? html`<button type="button" class="prog-item-head" data-action="open-ex" data-id="${it.exerciseId}" aria-label="${name}: open exercise">${head}</button>` : html`<div class="prog-item-head">${head}</div>`}
      ${it.skipped ? html`<p class="prog-flag"><span class="badge">Skipped</span></p>` : ''}
      ${sets.length ? html`<ul class="prog-sets" aria-label="Sets">${sets.map((r, i) => setChip(r, i, unit))}</ul>` : html`<p class="prog-quiet">No sets recorded.</p>`}
      ${it.pain ? html`<p class="prog-flag"><span class="badge badge-warn">${icon('alert', 12)}Pain flagged</span></p>` : ''}
      ${it.note ? html`<p class="prog-note">${icon('note', 16)}<span>${it.note}</span></p>` : ''}
    </section>`;
  }

  function checkRows(s, day) {
    const checks = s.checks && typeof s.checks === 'object' ? s.checks : {};
    const rows = [];
    if (day) {
      G().resolveDay(day).forEach(e => {
        if (e.type === 'drill') {
          const on = checks[e.item.slot] === true;
          rows.push({ on, name: (e.exercise && e.exercise.name) || 'Drill', sub: e.item.range ? fmt.range(e.item.range, e.item.unit) : '' });
        } else if (e.type === 'routine') {
          const ticked = e.drills.filter(d => checks[d.key] === true).length;
          const on = checks[e.item.slot] === true || (e.drills.length > 0 && ticked === e.drills.length);
          rows.push({ on, name: (e.routine && e.routine.name) || 'Routine', sub: (e.item.minutes ? e.item.minutes + ' min' : '') + (e.drills.length && ticked > 0 ? (e.item.minutes ? ' · ' : '') + ticked + ' of ' + e.drills.length + ' moves ticked' : '') });
        }
      });
    } else {
      // The plan day is gone: name what can still be resolved, once each,
      // and fold the rest into a single summary row.
      const seen = new Set();
      let unknown = 0;
      Object.keys(checks).filter(k => checks[k] === true).forEach(k => {
        const ex = A.exercise(k.split(':')[1] || '');
        if (!ex) { unknown++; return; }
        if (seen.has(ex.name)) return;
        seen.add(ex.name);
        rows.push({ on: true, name: ex.name, sub: '' });
      });
      if (unknown) rows.push({ on: true, name: unknown === 1 ? '1 other item ticked' : unknown + ' other items ticked', sub: 'From a plan day that no longer exists' });
    }
    return rows;
  }

  function sessionView(el, id) {
    const s = S().get('sessions', id);
    A.actions(el, {
      'open-ex'(b) { A.open('exercise', b.getAttribute('data-id')); },
      'back'() { A.back(); },
      edit() { const cur = S().get('sessions', id); if (!cur) return; A.showDay(cur.date, cur.id); },
      async del() {
        const cur = S().get('sessions', id);
        if (!cur) return;
        const ok = await A.confirm({
          title: 'Delete this session?',
          text: cur.title + ' on ' + fmt.date(cur.date, 'long') + ' and every set logged in it will be removed. You can undo it for a few seconds.',
          ok: 'Delete session', cancel: 'Keep it', danger: true
        });
        if (!ok) return;
        const restore = A.session.remove(id);
        A.refresh();
        A.back();
        A.toast('Session deleted', { action: { label: 'Undo', onTap() { try { restore(); } finally { A.refresh(); } } } });
      }
    });
    if (!s) {
      el.innerHTML = String(html`<div class="prog-view"><div class="empty">
        <div class="empty-icon">${icon('info', 26)}</div>
        <p class="empty-title">This session no longer exists</p>
        <p class="empty-text">It may have been deleted on another device. Your other sessions are not affected.</p>
        <button type="button" class="btn btn-secondary" data-action="back">${icon('back', 18)} Back</button>
      </div></div>`);
      return;
    }
    const plans = S().data.plans;
    const day = planDay(plans, s);
    const prog = s.programmeId ? G().programme(plans, s.programmeId) : null;
    const st = G().sessionStats(s, day || undefined);
    const t = typeOf(plans, s);
    const when = [];
    if (s.startedAt) when.push('Started ' + clockTime(s.startedAt));
    if (s.finishedAt) when.push('finished ' + clockTime(s.finishedAt));
    if (st.durationMin !== null) when.push(st.durationMin + ' min');
    const items = (s.items || []).filter(it => it && typeof it === 'object');
    const anyPain = items.some(it => it.pain === true);
    const rows = checkRows(s, day);
    const stat = (v, unit, label) => html`<div class="stat"><span class="stat-value">${v}${unit ? html`<span class="stat-unit">${unit}</span>` : ''}</span><span class="stat-label">${label}</span></div>`;
    const rule = A.lib && A.lib.RULES && A.lib.RULES.goldenRule;
    el.innerHTML = String(html`<div class="prog-view">
      <div class="card prog-s-head prog-t-${t}">
        <div class="card-title">${fmt.date(s.date, 'long')}</div>
        <h2 class="prog-s-title">${s.title}</h2>
        <p class="card-sub">${prog ? prog.name : (s.programmeId ? 'Programme no longer available' : 'Logged on its own, outside a programme')}${when.length ? ' · ' + when.join(' · ') : ''}</p>
        <p class="prog-flag"><span class="badge ${s.finishedAt ? 'badge-teal' : ''}">${s.finishedAt ? 'Finished' : 'Not finished'}</span>${anyPain ? html` <span class="badge badge-warn">${icon('alert', 12)}Pain flagged</span>` : ''}</p>
      </div>
      <div class="stats prog-stats">
        ${stat(st.setsLogged, st.setsPlanned ? 'of ' + st.setsPlanned : '', 'Sets done')}
        ${stat(st.itemsDone, st.itemsTotal ? 'of ' + st.itemsTotal : '', 'Moves done')}
        ${st.checksTotal ? stat(st.checksDone, 'of ' + st.checksTotal, 'Ticked off') : (st.durationMin !== null ? stat(st.durationMin, 'min', 'Time') : '')}
      </div>
      ${anyPain && rule ? html`<div class="banner banner-warn">${icon('alert', 20)}<p class="banner-text"><strong>Your rule:</strong> ${rule}</p></div>` : ''}
      ${items.length ? html`<h2 class="section-title">What you did <span class="section-title-aside">${items.length} ${plural(items.length, 'move', 'moves')}</span></h2>${items.map(itemCard)}` : ''}
      ${rows.length ? html`<h2 class="section-title">Routines and drills</h2>
        <div class="card card-flush"><div class="list-inset">${rows.map(r => html`<div class="list-row prog-check${r.on ? ' is-on' : ' is-muted'}"><span class="prog-checkmark" aria-hidden="true">${r.on ? icon('check', 14) : ''}</span><span class="list-row-main"><span class="list-row-title">${r.name}</span>${r.sub ? html`<span class="list-row-sub">${r.sub}</span>` : ''}</span><span class="${r.on ? 'badge badge-teal' : 'badge'}">${r.on ? 'Ticked' : 'Not ticked'}</span></div>`)}</div></div>` : ''}
      ${s.note && String(s.note).trim() ? html`<h2 class="section-title">Session note</h2><div class="card"><p class="prog-note prog-note-lg">${icon('note', 16)}<span>${s.note}</span></p></div>` : ''}
      ${!items.length && !rows.length && !(s.note && String(s.note).trim()) ? html`<div class="card"><p class="muted">Nothing was logged in this session.</p></div>` : ''}
      <div class="btn-row prog-actions">
        <button type="button" class="btn btn-secondary" data-action="edit">${icon('edit', 18)} Edit this session</button>
        <button type="button" class="btn btn-danger" data-action="del">${icon('trash', 18)} Delete session</button>
      </div>
    </div>`);
  }

  A.registerView('session', {
    title(id) { const s = S().get('sessions', id); return s ? s.title : 'Session'; },
    render: sessionView
  });

  window.CaliProgress = { open(id) { A.open('session', id); } };
})();
