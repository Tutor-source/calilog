/*
 * js/screens/today.js  ->  window.CaliToday          The Today screen: open it, see the day's session, log it set by set.
 * Classic script, one IIFE. Needs js/app.js (CaliApp) and, through it, CaliStore / CaliLogic / CaliLib. Styles: css/today.css
 * (every selector is scoped under .today, or .today-sheet for the sheets this screen opens).
 *
 * WHAT IT SHOWS (for the date CaliApp.state.todayDate, or CaliApp.today() when that is empty)
 *   Header (Today or the weekday, long date, programme · day title) · a Monday-to-Sunday week strip (CaliLogic.weekOf,
 *   tap a day to select it, "Back to today" chip) · a day card (type tag, minutes, sets-done ring once logging has
 *   started; in a flex "gym" week: "Session N of 2–3 this week. Last session ..." plus the How often rule; on a rest
 *   day its note and "Log something anyway"; when the week was moved after today's session was started: "Your plan
 *   changed. Today's plan is now <title>." with "Start that session") · a first-time welcome card (no sessions at all) · the golden rule
 *   (dismissible for the day) · the session grouped by block (Warm-up, Skill, Strength, Core, Mobility, Cool-down):
 *   routine rows (expand to tick single drills, "Tick all"), drill tick rows, exercise cards (set rows with stepper,
 *   stopwatch for holds, RIR chips, done tick; Add set / Remove set; Pain toggle with back-off advice; move-up
 *   advice when every planned set is done; overflow sheet) · Add exercise · session note · Finish session.
 *   A future date is a read-only preview; a finished session shows "Session complete" with a summary and
 *   "Keep editing". Desktop: emptyDetail() shows the "up next" exercise with its animated figure and cues.
 *
 * DATA RULES
 *   Nothing is saved just because the screen was opened: until the first real action it renders straight from the plan
 *   (virtual items built like CaliLogic.newSession builds them). The first action calls CaliApp.session.ensure(date).
 *   Every render and every action re-reads CaliApp.session.find(date) / CaliStore; no record is held across renders.
 *   Every change is saved at once (CaliApp.session.save, CaliStore.save('plans' | 'settings')); the session note and
 *   an item note are saved as you type (debounced, flushed on blur, re-render and when the tab is left).
 *   Updating one set re-renders only that card plus the week strip / day card (focus and scroll are kept); structural
 *   changes (add exercise, plan edits, finish) go through CaliApp.refresh().
 *
 * CONVENTIONS OTHER SCREENS MAY MEET IN THE DATA
 *   session.checks      checks[routineSlot] = true (whole routine), checks[routineSlot + ':' + exerciseId] = true (one
 *                       drill), checks[drillSlot] = true (a drill entry such as the easy walk). Unticked keys are deleted.
 *   item.altOf          "Use <alt> instead today": the plan item stays in the session with skipped: true, and a new item
 *                       { slot: null, altOf: <that slot>, exerciseId: <alt id>, target: copy of the plan target, ... }
 *                       is inserted right after it. (A slot item with a changed exerciseId would be switched back by
 *                       CaliLogic.syncSession, so the alternative is kept as an extra item.) "Back to <name> today"
 *                       removes it while it has no done sets.
 *   settings.dismissed  'today-welcome' (welcome card hidden), 'today-golden:<date>' (golden rule hidden that day),
 *                       'today-notyet:<date>:<slot or key>' ("Not yet" on a move-up suggestion). Dated keys older than
 *                       30 days are pruned whenever this screen writes one.
 *   custom exercises    "Create your own" upserts { id: CaliStore.uid('c'), name, category, unit: 'reps'|'sec', perSide }.
 *   Moving up / dropping back / swapping changes the PLAN (CaliLogic.swapExercise, optionally allMatching) and offers
 *   Undo, and so does "Remove from my plan". Undo puts back only what that action changed, into the plan as it is now
 *   (CaliLogic.restoreSwap / restoreItem); the whole earlier plan is never copied back, because a change from the
 *   other device may have arrived in between.
 *
 * PUBLIC  window.CaliToday = { model() }   model() returns what the screen would render now (for tests / debugging).
 * CHECK   node tools/browser.js index.html --strict --shot out.png
 *         (add --ls-file with a seed of sessions; the screen's scripted checks live with its implementation report).
 */
(function () {
  'use strict';
  const A = window.CaliApp;
  const { html, raw, fmt, icon } = A;
  const S = () => A.store;
  const G = () => A.logic;
  const L = () => A.lib;

  const BLOCKS = [['warmup', 'Warm-up'], ['skill', 'Skill'], ['strength', 'Strength'], ['core', 'Core'], ['mobility', 'Mobility'], ['cooldown', 'Cool-down']];
  const BLOCK_RANK = {};
  const BLOCK_LABEL = {};
  BLOCKS.forEach((b, i) => { BLOCK_RANK[b[0]] = i; BLOCK_LABEL[b[0]] = b[1]; });
  const DAY_TYPE = { skill: ['skill', 'Skill day'], strength: ['push', 'Strength day'], mobility: ['mobility', 'Mobility day'], rest: ['other', 'Rest day'] };
  const EQUIP_WORD = { bar: 'bar', chairs: 'chairs', wall: 'wall', box: 'box', table: 'table', parallettes: 'parallettes', band: 'band', doorframe: 'door frame', rings: 'rings' };
  const DOW_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const DOW_NAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const STATUS_WORD = { done: 'done', partial: 'partly done', planned: 'planned', missed: 'missed', rest: 'rest day', none: 'nothing planned' };

  let root = null;                      /* the persistent .screen-body the shell gave us */
  const ui = { expanded: new Set(), noteTimer: 0, upNext: null, bound: new WeakSet(), shown: '' };

  /* ============================================================== small helpers */
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const copy = v => JSON.parse(JSON.stringify(v));
  const num = v => typeof v === 'number' && isFinite(v);
  function exName(id) { const e = A.exercise(id); return e ? e.name : String(id || 'Unknown exercise'); }
  function unitOf(item) {
    const t = item && item.target;
    if (t && (t.unit === 'sec' || t.unit === 'reps')) return t.unit;
    const e = A.exercise(item && item.exerciseId);
    return e && e.unit === 'sec' ? 'sec' : 'reps';
  }
  function unitShort(unit, v) { return unit === 'sec' ? 's' : (v === 1 ? 'rep' : 'reps'); }
  function restWords(sec) { return sec >= 60 && sec % 60 === 0 ? (sec / 60) + ' min' : sec + ' s'; }
  function selDate() {
    const d = A.state.todayDate;
    return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : A.today();
  }
  function dayById(plans, id) {
    const progs = isObj(plans) && isObj(plans.programmes) ? plans.programmes : {};
    for (const k of Object.keys(progs)) {
      const p = progs[k];
      const d = p && Array.isArray(p.days) ? p.days.find(x => x && x.id === id) : null;
      if (d) return { programme: p, day: d };
    }
    return null;
  }
  function blockFor(exId) {
    const c = A.cat(exId).id;
    return c === 'skill' ? 'skill' : c === 'core' ? 'core' : c === 'mobility' ? 'mobility' : 'strength';
  }
  function emptyRow() { return { value: null, rir: null, done: false }; }
  /* a session item built from a plan item exactly like CaliLogic.newSession does */
  function fromPlan(it) {
    const sets = Array.isArray(it.sets) ? it.sets : [1, 1];
    /* the same rule as CaliLogic's planRows: two usable numbers or one row, and never more than 20 (its MAX_ROWS) */
    const want = num(sets[0]) && num(sets[1]) ? Math.floor(sets[0]) : 1;
    const n = want >= 1 ? Math.min(20, want) : 1;
    const rows = [];
    for (let i = 0; i < n; i++) rows.push(emptyRow());
    return {
      slot: it.slot, exerciseId: it.exerciseId,
      target: {
        sets: copy(sets), range: Array.isArray(it.range) ? copy(it.range) : null, unit: it.unit === 'sec' ? 'sec' : 'reps',
        restSec: num(it.restSec) ? it.restSec : null, rir: Array.isArray(it.rir) ? copy(it.rir) : null, perSide: it.perSide === true
      },
      sets: rows, pain: false, note: '', skipped: false
    };
  }
  function rowsOf(item) { return Array.isArray(item && item.sets) ? item.sets.filter(isObj) : []; }
  function doneCount(item) { return rowsOf(item).filter(r => r.done === true).length; }
  function planned(item) {
    const t = item && item.target;
    if (t && Array.isArray(t.sets) && num(t.sets[0]) && t.sets[0] > 0) return t.sets[0];
    return Math.max(1, rowsOf(item).length);
  }
  function itemDone(item) { return doneCount(item) >= planned(item); }
  function checksOf(s) { return s && isObj(s.checks) ? s.checks : {}; }

  /* ============================================================== settings.dismissed */
  function isDismissed(k) { const d = S().data.settings && S().data.settings.dismissed; return !!(isObj(d) && d[k]); }
  function setDismissed(k) {
    const set = S().data.settings;
    if (!isObj(set.dismissed)) set.dismissed = {};
    set.dismissed[k] = true;
    const cutoff = G().addDays(A.today(), -30);
    Object.keys(set.dismissed).forEach(key => {
      const m = /^today-[a-z]+:(\d{4}-\d{2}-\d{2})/.exec(key);
      if (m && m[1] < cutoff) delete set.dismissed[key];
    });
    S().save('settings');
  }

  /* ============================================================== the model: everything a render needs, read fresh */
  function model() {
    const store = S(), lg = G();
    const today = A.today();
    const date = selDate();
    const plans = store.data.plans;
    const hit = lg.dayFor(plans, date);
    const session = A.session.find(date);
    let programme = hit ? hit.programme : lg.programme(plans);
    let srcDay = hit ? hit.day : null;
    if (session) {
      if (session.dayId) {
        const f = dayById(plans, session.dayId);
        srcDay = f ? f.day : null;
        if (f) programme = f.programme;
      } else srcDay = null;
    }
    const planDay = hit ? hit.day : null;
    const hasPlan = !!(planDay && Array.isArray(planDay.items) && planDay.items.length);
    /* A session that follows no plan day, on a date that has a planned session (the week was moved after it was
       logged, or it is a second session of that date opened from Progress), is shown as what it is: an extra
       session, not under the planned day's title, type and minutes. */
    const showDay = session && !srcDay && hasPlan ? null : (srcDay || planDay);
    /* opened on purpose ("Edit this session", "Start that session"). A pin left from another date does not count. */
    const pinned = !!session && A.state.todaySessionId === session.id;
    const sessions = store.sessions();
    const m = {
      today, date, plans, programme, planDay, srcDay, showDay, session, sessions,
      isToday: date === today, future: date > today,
      /* The week was moved after today's session was started. CaliApp.session.find keeps that session as today's,
         so the session the plan now has today is offered in the day card (handlers.planDay) instead of being lost. */
      planInstead: date === today && session && !pinned && hasPlan && session.dayId !== planDay.id ? planDay : null,
      finished: !!(session && session.finishedAt != null),
      isRest: !!(showDay && (!Array.isArray(showDay.items) || !showDay.items.length)) && !session,
      settings: store.data.settings || {}
    };
    m.entries = build(m);
    m.stats = session ? lg.sessionStats(session, srcDay || undefined) : null;
    return m;
  }

  function build(m) {
    const items = m.session && Array.isArray(m.session.items) ? m.session.items : null;
    const used = new Set();
    const out = [];
    (m.srcDay ? G().resolveDay(m.srcDay) : []).forEach(e => {
      const it = e.item;
      if (e.type === 'routine') { out.push({ type: 'routine', block: it.block, key: 'r:' + it.slot, entry: e, plan: it }); return; }
      if (e.type === 'drill') { out.push({ type: 'drill', block: it.block, key: 'd:' + it.slot, entry: e, plan: it }); return; }
      let idx = -1, alt = false;
      if (items) {
        const ai = items.findIndex(x => isObj(x) && x.slot == null && x.altOf === it.slot);
        const pi = items.findIndex(x => isObj(x) && x.slot === it.slot);
        if (ai >= 0) { idx = ai; alt = true; if (pi >= 0) used.add(pi); } else idx = pi;
      }
      if (idx >= 0) used.add(idx);
      out.push({
        type: 'work', block: it.block, key: alt ? 'x:' + idx : 's:' + it.slot,
        item: idx >= 0 ? items[idx] : fromPlan(it), plan: it, virtual: idx < 0, alt
      });
    });
    if (items) {
      items.forEach((x, i) => {
        if (used.has(i) || !isObj(x)) return;
        const f = typeof x.slot === 'string' ? G().findItem(m.plans, x.slot) : null;
        out.push({ type: 'work', block: (f && f.item.block) || blockFor(x.exerciseId), key: 'x:' + i, item: x, plan: null, virtual: false, extra: true });
      });
    }
    return out.map((r, i) => ({ r, i }))
      .sort((a, b) => ((BLOCK_RANK[a.r.block] ?? 2) - (BLOCK_RANK[b.r.block] ?? 2)) || a.i - b.i)
      .map(x => x.r);
  }
  const locate = (m, key) => m.entries.find(r => r.key === key) || null;

  /* For an action: make sure the session exists (first real action), then return the live item behind a card. */
  function liveSession() {
    /* guard: never act on a date other than the one on screen; show the right day instead */
    if (ui.shown !== shownKey()) { A.refresh(); return null; }
    const date = selDate();
    if (date > A.today()) { A.toast('You can log this day when it comes. For now it is a preview.'); return null; }
    return A.session.ensure(date);
  }
  function live(key) {
    if (!liveSession()) return null;
    let m = model();
    let row = locate(m, key);
    if (row && row.virtual && m.session) {
      insertPlanItem(m.session, row.plan, m.srcDay);
      A.session.save(m.session);
      m = model();
      row = locate(m, key);
    }
    if (!row || !m.session) return null;
    return { m, row, item: row.item, session: m.session };
  }
  /* an older session lacks a plan slot: add it where the plan's order puts it */
  function insertPlanItem(session, planIt, day) {
    const order = {};
    G().resolveDay(day).forEach((e, i) => { if (e.type === 'work') order[e.item.slot] = i; });
    const k = order[planIt.slot];
    let at = 0;
    session.items.forEach((x, i) => { if (isObj(x) && order[x.slot] !== undefined && order[x.slot] < k) at = i + 1; });
    session.items.splice(at, 0, fromPlan(planIt));
  }
  function save(session) { return A.session.save(session); }

  /* ============================================================== suggestions and history lines */
  function lastFor(m, exId) { return G().lastTime(m.sessions, exId, m.date); }
  function suggestion(row, last, i) {
    if (last && last.sets[i] && num(last.sets[i].value)) return last.sets[i].value;
    const r = row.item.target && row.item.target.range;
    return Array.isArray(r) && num(r[0]) ? r[0] : null;
  }
  function valuesText(sets, unit) {
    const vals = sets.map(s => s.value);
    if (!vals.length) return '';
    const u = unit === 'sec' ? ' s' : (vals.length === 1 && vals[0] === 1 ? ' rep' : ' reps');
    return vals.join(', ') + u;
  }
  function lastLine(last, unit) {
    if (!last) return '';
    return 'Last time, ' + fmt.date(last.date) + ': ' + valuesText(last.sets, unit) + (last.avgRir != null ? ' at RIR ' + fmt.rir(last.avgRir) : '');
  }
  function targetBits(t, planIt) {
    if (!isObj(t)) return ['No target set'];
    const bits = [];
    const sets = Array.isArray(t.sets) ? fmt.sets(t.sets) : '';
    const range = t.range ? fmt.range(t.range, t.unit, t.perSide) : '';
    if (sets && range) bits.push(sets + ' \u00d7 ' + range);
    else if (range) bits.push(range);
    else if (sets) bits.push(sets + ' sets');
    const rest = planIt && planIt.rest ? planIt.rest : (num(t.restSec) && t.restSec > 0 ? restWords(t.restSec) : null);
    if (rest) bits.push('rest ' + rest);
    if (Array.isArray(t.rir)) bits.push('RIR ' + fmt.rir(t.rir));
    return bits;
  }

  /* ============================================================== focus keeping */
  function focusKey() {
    const a = document.activeElement;
    return a && root && root.contains(a) && a.getAttribute ? a.getAttribute('data-k') : null;
  }
  function restoreFocus(k) {
    if (!k || !root) return;
    const el = root.querySelector('[data-k="' + CSS.escape(k) + '"]');
    if (el && document.activeElement !== el) { try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }

  /* ============================================================== render: page */
  function render(el) {
    root = el;
    flushNote();
    const k = focusKey();
    const m = model();
    el.innerHTML = String(page(m));
    restoreFocus(k);
    bind(el);
    ui.upNext = upNextId(m);
    ui.shown = shownKey();
  }
  /* what the screen on display was rendered for: the date and the pinned session, if any */
  function shownKey() { return selDate() + '|' + (A.state.todaySessionId || ''); }

  function page(m) {
    const title = m.isToday ? 'Today' : DOW_NAME[G().dowOf(m.date)];
    const sub2 = [m.programme && m.programme.name, m.showDay && m.showDay.title].filter(Boolean).join(' \u00b7 ');
    const sub = html`<span>${fmt.date(m.date, 'long')}</span>${sub2 ? html`<span class="today-sub2">${sub2}</span>` : ''}`;
    const back = m.isToday ? '' : html`<div class="today-backrow"><span>${m.future ? 'Looking ahead to a later day.' : 'Filling in an earlier day.'}</span><button type="button" class="chip chip-sm today-back" data-action="gotoday" data-k="gotoday">${icon('undo', 16)}Back to today</button></div>`;
    return html`<div class="today${m.future ? ' is-future' : ''}">
      ${A.header(title, sub)}${back}
      <div class="today-top" data-region="top">${top(m)}</div>
      ${welcome(m)}
      ${body(m)}
    </div>`;
  }

  function top(m) { return html`${strip(m)}${dayCard(m)}`; }

  /* ----- week strip */
  function strip(m) {
    const set = m.settings;
    const since = set.startedOn || m.today;
    const wk = G().weekOf(m.sessions, m.plans, m.date, { since: since < m.today ? since : m.today });
    return html`<div class="today-week" role="group" aria-label="Week of ${fmt.date(wk.start, 'long')}">${wk.days.map(d => {
      let st = d.status;
      if (st === 'planned' || st === 'missed') st = d.date < m.today ? 'missed' : 'planned';
      const isToday = d.date === m.today, sel = d.date === m.date;
      const label = fmt.date(d.date, 'long') + (isToday ? ', today' : '') + ': ' + STATUS_WORD[st];
      return html`<button type="button" class="today-day st-${st}${isToday ? ' is-today' : ''}${sel ? ' is-sel' : ''}" data-action="date" data-date="${d.date}" data-k="${'day:' + d.date}" aria-pressed="${sel ? 'true' : 'false'}" aria-label="${label}">
        <span class="today-day-dow" aria-hidden="true">${DOW_LETTER[d.dow]}</span><span class="today-day-num" aria-hidden="true">${Number(d.date.slice(8))}</span><span class="today-day-mark" aria-hidden="true">${st === 'done' ? icon('check', 12) : ''}</span></button>`;
    })}</div>`;
  }

  /* ----- day card */
  /* the session the plan has today, when the one on screen is another (see planInstead in model()) */
  function instead(m) {
    if (!m.planInstead) return '';
    return html`<div class="today-instead"><p class="today-rule"><span class="today-rule-k">Your plan changed</span>Today's plan is now <strong>${m.planInstead.title}</strong>.</p>
      <div><button type="button" class="btn btn-plain btn-sm today-anyway" data-action="planDay" data-k="planday" aria-label="${'Start that session: ' + m.planInstead.title}">${icon('plus', 16)}Start that session</button></div></div>`;
  }
  function dayCard(m) {
    const d = m.showDay;
    if (!d) {
      return html`<section class="card today-daycard"><div class="card-heading">${m.session ? 'Extra session' : 'No plan for this day'}</div>
        <p class="card-sub">${m.session ? 'Logged outside your plan.' : 'Choose a programme in Settings, or log a session of your own.'}</p>
        ${m.session || m.future ? '' : html`<div class="btn-row today-daycard-acts"><button type="button" class="btn btn-secondary btn-sm" data-action="settings">${icon('settings', 16)}Settings</button><button type="button" class="btn btn-plain btn-sm" data-action="logAnyway">Log something anyway</button></div>`}
        ${instead(m)}</section>`;
    }
    const type = DAY_TYPE[d.type] || DAY_TYPE.skill;
    const isRest = !Array.isArray(d.items) || !d.items.length;
    const work = m.entries.filter(r => r.type === 'work' && !r.item.skipped).length;
    const st = m.stats;
    const started = !!(st && (st.setsDone > 0 || st.checksDone > 0));
    const meta = [];
    if (num(d.minutes)) meta.push('About ' + d.minutes + ' min');
    if (work) meta.push(work + (work === 1 ? ' exercise' : ' exercises'));
    const flex = m.programme && m.programme.schedule === 'flex' && !isRest;
    return html`<section class="card today-daycard">
      <div class="today-daycard-main">
        <div class="today-daycard-text">
          <div class="today-daycard-tags"><span class="tag tag-dot cat-${type[0]}">${type[1]}</span>${meta.length ? html`<span class="today-daycard-meta">${meta.join(' \u00b7 ')}</span>` : ''}</div>
          <h2 class="card-heading">${m.session && !m.srcDay ? 'Extra session' : d.title}</h2>
          ${flex ? flexLine(m) : ''}
        </div>
        ${started && st.setsPlanned ? html`<div class="today-daycard-ring"><div class="ring" style="--p:${(st.setsDone / st.setsPlanned).toFixed(3)}" role="img" aria-label="${st.setsDone} of ${st.setsPlanned} sets done"><span class="ring-value">${st.setsDone}/${st.setsPlanned}</span></div><span class="today-ring-label">sets</span></div>` : ''}
      </div>
      ${flex ? html`<p class="today-rule"><span class="today-rule-k">How often</span>${L().RULES.howOften}</p>` : ''}
      ${isRest && !m.session ? html`<p class="today-restnote">${d.note || 'Rest today.'}</p>${m.future ? '' : html`<div><button type="button" class="btn btn-plain btn-sm today-anyway" data-action="logAnyway" data-k="anyway">${icon('plus', 16)}Log something anyway</button></div>`}` : ''}
      ${instead(m)}
    </section>`;
  }
  function flexLine(m) {
    const lg = G();
    const counted = m.sessions.filter(s => !lg.isEmpty(s));
    const mon = lg.mondayOf(m.date);
    const before = counted.filter(s => s.date >= mon && s.date < m.date).length;
    const per = m.programme.perWeek ? fmt.sets(m.programme.perWeek) : '2\u20133';
    const prev = counted.filter(s => s.date < m.date).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    let lastTxt = 'No earlier session logged yet.', warn = false;
    if (prev) {
      const gap = lg.daysBetween(prev.date, m.date);
      warn = gap === 1;
      if (m.isToday) lastTxt = 'Last session ' + (gap === 1 ? 'yesterday.' : gap + ' days ago.');
      else lastTxt = 'Last session ' + (gap === 1 ? 'the day before.' : gap + ' days before.');
    }
    return html`<p class="today-flex">Session ${before + 1} of ${per} this week. ${lastTxt}${warn ? html` <span class="today-flex-warn">Your rule asks for a rest day in between.</span>` : ''}</p>`;
  }

  /* ----- welcome (first time) */
  function welcome(m) {
    if (m.sessions.length || isDismissed('today-welcome')) return '';
    return html`<section class="card today-welcome" aria-label="Welcome">
      <div class="card-head"><div class="card-title">Welcome to CaliLog</div><button type="button" class="icon-btn" data-action="welcomeOff" data-k="welcomeOff" aria-label="Hide the welcome note">${icon('close', 18)}</button></div>
      <p class="today-welcome-lead">Below is the session from your plan. Log each set as you go: tap the tick when a set is done.</p>
      <ul class="bullets">
        <li><strong>Skills</strong> shows the moves you are working toward, one step at a time.</li>
        <li><strong>Library</strong> has every exercise, with a model showing how to do it.</li>
        <li><strong>Progress</strong> shows your history, best sets and how often you train.</li>
      </ul>
      <p class="today-welcome-rir">RIR means reps in reserve: how many more good reps you could have done.</p>
      <div><button type="button" class="btn btn-plain btn-sm today-welcome-link" data-action="rirInfo" data-k="rirInfo">${icon('info', 16)}What is RIR?</button></div>
    </section>`;
  }

  /* ----- body by mode */
  function body(m) {
    if (m.future) {
      if (!m.entries.length) return '';
      return html`<div class="banner banner-info">${icon('calendar', 20)}<div class="banner-text"><strong>A preview.</strong> You can log this session on the day.</div></div>${groups(m, 'preview')}`;
    }
    if (m.finished) return finishedBody(m);
    if (!m.session && m.isRest) return '';
    if (!m.session && !m.showDay) return '';
    const hasWork = m.entries.some(r => r.type === 'work');
    const golden = hasWork && !isDismissed('today-golden:' + m.date)
      ? html`<div class="banner banner-info today-golden" role="note">${icon('alert', 20)}<div class="banner-text"><strong>Your golden rule.</strong> ${L().RULES.goldenRule}</div><button type="button" class="icon-btn today-golden-x" data-action="goldenOff" data-k="goldenOff" aria-label="Hide the golden rule for today">${icon('close', 18)}</button></div>` : '';
    const empty = !m.entries.length
      ? html`<div class="card empty today-empty"><div class="empty-icon">${icon('plus', 26)}</div><p class="empty-title">Nothing logged yet</p><p class="empty-text">Add an exercise below to log your sets, or write a note about what you did.</p></div>` : '';
    return html`${golden}${empty}${groups(m, 'log')}${foot(m)}`;
  }

  function groups(m, mode) {
    const out = [];
    let cur = null, bucket = [];
    const flush = () => { if (cur !== null) out.push(group(m, cur, bucket, mode)); };
    m.entries.forEach(r => {
      if (r.block !== cur) { flush(); cur = r.block; bucket = []; }
      bucket.push(r);
    });
    flush();
    return out;
  }
  function group(m, block, rows, mode) {
    const work = rows.filter(r => r.type === 'work' && !r.item.skipped);
    const aside = mode === 'log' && work.length ? asideText(work) : '';
    return html`<section class="today-group" aria-label="${BLOCK_LABEL[block] || block}">
      <h2 class="section-title">${BLOCK_LABEL[block] || block}${aside ? html` <span class="section-title-aside" data-aside="${block}">${aside}</span>` : ''}</h2>
      ${mode === 'preview' ? html`<div class="list">${rows.map(r => previewRow(r))}</div>` : rows.map(r => rowHtml(m, r))}
    </section>`;
  }
  function asideText(work) { return work.filter(r => itemDone(r.item)).length + ' of ' + work.length + ' done'; }

  function rowHtml(m, r) {
    if (r.type === 'routine') return routineRow(m, r);
    if (r.type === 'drill') return drillRow(m, r);
    return exCard(m, r);
  }

  /* ----- preview rows (future dates) */
  function previewRow(r) {
    if (r.type === 'routine') {
      const e = r.entry;
      return html`<div class="list-row"><span class="list-row-lead plain">${icon(r.block === 'cooldown' ? 'timer' : 'flame', 22)}</span><span class="list-row-main"><span class="list-row-title">${(e.routine && e.routine.name) || 'Routine'}</span><span class="list-row-sub">${r.plan.minutes} min${e.drills.length ? ' \u00b7 ' + e.drills.length + ' moves' : ''}</span></span></div>`;
    }
    const id = r.type === 'drill' ? r.plan.exerciseId : r.item.exerciseId;
    const t = r.type === 'drill' ? [fmt.range(r.plan.range, r.plan.unit, r.plan.perSide)] : targetBits(r.item.target, r.plan);
    const known = !!A.exercise(id);
    const inner = html`<span class="list-row-lead">${A.figure.thumb(id, { size: 48 })}</span><span class="list-row-main"><span class="list-row-title">${exName(id)}</span><span class="list-row-sub meta">${t.map(b => html`<span>${b}</span>`)}</span></span>`;
    return known
      ? html`<button type="button" class="list-row" data-action="open" data-id="${id}">${inner}<span class="list-row-chev">${icon('chevron', 18)}</span></button>`
      : html`<div class="list-row">${inner}</div>`;
  }

  /* ----- routine rows */
  function routineRow(m, r) {
    const e = r.entry, slot = r.plan.slot, checks = checksOf(m.session);
    const ticked = checks[slot] === true || (e.drills.length > 0 && e.drills.every(d => checks[d.key] === true));
    const nDone = e.drills.filter(d => checks[d.key] === true).length;
    const open = ui.expanded.has(m.date + '|' + r.key);
    const name = (e.routine && e.routine.name) || 'Routine';
    const sub = r.plan.minutes + ' min' + (e.drills.length ? ' \u00b7 ' + (nDone && !ticked ? nDone + ' of ' + e.drills.length + ' moves' : e.drills.length + ' moves') : '');
    return html`<div class="card card-flush today-routine${ticked ? ' is-ticked' : ''}" data-card="${r.key}">
      <div class="today-routine-head">
        <button type="button" class="today-routine-toggle" data-action="expand" data-k="${r.key + '|exp'}" aria-expanded="${open ? 'true' : 'false'}">
          <span class="list-row-lead plain">${icon(r.block === 'cooldown' ? 'timer' : 'flame', 22)}</span>
          <span class="list-row-main"><span class="list-row-title">${name}</span><span class="list-row-sub">${sub}</span></span>
          <span class="today-chev">${icon('chevron-down', 18)}</span>
        </button>
        <span class="today-tickwrap"><button type="button" class="tick" data-action="tickRoutine" data-k="${r.key + '|tick'}" aria-pressed="${ticked ? 'true' : 'false'}" aria-label="${name} done"></button></span>
      </div>
      ${r.plan.note ? html`<p class="today-routine-note">${r.plan.note}</p>` : ''}
      ${open ? html`<div class="today-drills">
        ${e.drills.map(d => {
          const id = d.exercise ? d.exercise.id : d.key.slice(d.key.indexOf(':') + 1);
          const on = checks[d.key] === true || checks[slot] === true;
          return html`<div class="today-drill${on ? ' is-ticked' : ''}">
            <button type="button" class="today-drill-thumb" data-action="open" data-id="${id}" tabindex="-1" aria-hidden="true">${A.figure.thumb(id, { size: 40 })}</button>
            <div class="today-drill-main"><button type="button" class="today-link" data-action="open" data-id="${id}" data-k="${r.key + '|o|' + d.key}">${d.exercise ? d.exercise.name : id}</button>
              <span class="today-drill-sub">${d.dose}${d.sets > 1 ? ' \u00d7 ' + d.sets : ''}${d.note ? ' \u00b7 ' + d.note : ''}</span></div>
            <span class="today-tickwrap"><button type="button" class="tick" data-action="tickDrill" data-dk="${d.key}" data-k="${r.key + '|t|' + d.key}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${(d.exercise ? d.exercise.name : id) + ' done'}"></button></span>
          </div>`;
        })}
        <div class="today-drills-foot"><button type="button" class="btn btn-secondary btn-sm" data-action="tickAll" data-k="${r.key + '|all'}">${icon('check', 16)}Tick all</button></div>
      </div>` : ''}
    </div>`;
  }
  function drillRow(m, r) {
    const it = r.plan, on = checksOf(m.session)[it.slot] === true;
    const id = it.exerciseId;
    return html`<div class="card card-flush today-routine${on ? ' is-ticked' : ''}" data-card="${r.key}">
      <div class="today-routine-head">
        <button type="button" class="today-routine-toggle" data-action="open" data-id="${id}" data-k="${r.key + '|o'}">
          <span class="list-row-lead">${A.figure.thumb(id, { size: 44 })}</span>
          <span class="list-row-main"><span class="list-row-title">${exName(id)}</span><span class="list-row-sub">${fmt.range(it.range, it.unit, it.perSide)}</span></span>
        </button>
        <span class="today-tickwrap"><button type="button" class="tick" data-action="tickItem" data-k="${r.key + '|tick'}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${exName(id) + ' done'}"></button></span>
      </div>
      ${it.note ? html`<p class="today-routine-note">${it.note}</p>` : ''}
    </div>`;
  }

  /* ----- exercise card */
  function exCard(m, r) {
    const it = r.item, id = it.exerciseId, ex = A.exercise(id);
    const name = exName(id);
    const unit = unitOf(it);
    const key = r.key;
    const head = html`<div class="today-ex-head">
      ${ex ? html`<button type="button" class="today-ex-thumb" data-action="open" data-id="${id}" tabindex="-1" aria-hidden="true">${A.figure.thumb(id, { size: 52 })}</button>` : html`<span class="today-ex-thumb">${A.figure.thumb(id, { size: 52 })}</span>`}
      <div class="today-ex-titles">
        ${ex ? html`<button type="button" class="today-ex-name" data-action="open" data-id="${id}" data-k="${key + '|name'}">${name}</button>` : html`<span class="today-ex-name">${name}</span>`}
        <span class="today-ex-target meta">${targetBits(it.target, r.plan).map(b => html`<span>${b}</span>`)}</span>
        ${badges(r)}
      </div>
      <button type="button" class="icon-btn today-ex-more" data-action="more" data-k="${key + '|more'}" aria-label="${'More options for ' + name}">${icon('more', 22)}</button>
    </div>`;
    if (it.skipped) {
      return html`<article class="card today-ex is-skipped" data-card="${key}" aria-label="${name + ', skipped'}">${head}
        <div class="today-ex-skipline"><span class="muted">Skipped today.</span><button type="button" class="btn btn-plain btn-sm" data-action="unskip" data-k="${key + '|unskip'}">Unskip</button></div></article>`;
    }
    const last = lastFor(m, id);
    const how = r.alt ? 'Instead of ' + exName(r.plan.exerciseId) + ' today. Your plan stays the same.' : (r.plan && r.plan.note) || '';
    const rows = rowsOf(it);
    const isWatch = unit === 'sec';
    const lastRow = rows[rows.length - 1];
    return html`<article class="card today-ex${itemDone(it) ? ' is-complete' : ''}" data-card="${key}" aria-label="${name}">
      ${head}
      ${how ? html`<p class="today-ex-how">${how}</p>` : ''}
      ${it.note ? html`<p class="today-ex-note">${icon('note', 15)}<span>${it.note}</span></p>` : ''}
      ${last ? html`<p class="today-ex-last">${icon('calendar', 15)}<span>${lastLine(last, unit)}</span></p>` : ''}
      <div class="today-sets">
        <div class="setrow-head today-sets-head" aria-hidden="true"><span>Set</span><span>${unit === 'sec' ? 'Seconds' : 'Reps'}</span><span>Done</span></div>
        ${rows.map((row, i) => setRow(r, row, i, suggestion(r, last, i), unit, isWatch, name))}
      </div>
      <div class="today-ex-tools">
        <button type="button" class="btn btn-secondary btn-sm" data-action="addSet" data-k="${key + '|add'}">${icon('plus', 16)}Add set</button>
        ${rows.length > 1 && rows.length > planned(it) && lastRow && !lastRow.done ? html`<button type="button" class="btn btn-plain btn-sm" data-action="removeSet" data-k="${key + '|rm'}">Remove set ${rows.length}</button>` : ''}
        <span class="grow"></span>
        <button type="button" class="chip chip-sm today-pain" data-action="pain" data-k="${key + '|pain'}" aria-pressed="${it.pain ? 'true' : 'false'}">${icon('alert', 16)}Pain</button>
      </div>
      ${advice(m, r)}
    </article>`;
  }
  function badges(r) {
    const b = [];
    if (r.plan && r.plan.light) b.push(html`<span class="badge">Light</span>`);
    if (r.plan && r.plan.optional) b.push(html`<span class="badge badge-blue">Optional</span>`);
    if (r.alt) b.push(html`<span class="badge badge-teal">Swapped today</span>`);
    if (r.extra && !r.alt) b.push(html`<span class="badge">Added today</span>`);
    if (r.item.pain) b.push(html`<span class="badge badge-danger">Pain</span>`);
    return b.length ? html`<span class="today-ex-badges">${b}</span>` : '';
  }
  function setRow(r, row, i, sugg, unit, isWatch, name) {
    const key = r.key, n = i + 1;
    const has = num(row.value);
    const shown = has ? row.value : (sugg != null ? sugg : '');
    const word = unit === 'sec' ? 'seconds' : 'reps';
    return html`<div class="setrow today-set${row.done ? ' is-done' : ''}${isWatch ? ' has-watch' : ''}" data-row="${i}">
      <span class="setrow-num" aria-hidden="true">${n}</span>
      <div class="stepper stepper-sm">
        <button type="button" class="stepper-btn" data-action="dec" data-k="${key + '|' + i + '|dec'}" aria-label="${'Fewer ' + word + ', set ' + n}">${icon('minus', 20)}</button>
        <div class="stepper-value"><input class="stepper-input${has ? '' : ' is-suggested'}" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" data-input="value" data-k="${key + '|' + i + '|val'}" value="${shown}" placeholder="0" aria-label="${name + ', set ' + n + ', ' + word + (has ? '' : ' (suggested)')}"><span class="stepper-unit">${unitShort(unit, shown)}</span></div>
        <button type="button" class="stepper-btn" data-action="inc" data-k="${key + '|' + i + '|inc'}" aria-label="${'More ' + word + ', set ' + n}">${icon('plus', 20)}</button>
      </div>
      ${isWatch ? html`<button type="button" class="icon-btn is-filled today-watch" data-action="watch" data-k="${key + '|' + i + '|watch'}" aria-label="${'Time set ' + n + ' with the stopwatch'}">${icon('stopwatch', 20)}</button>` : ''}
      <button type="button" class="tick tick-lg setrow-done" data-action="done" data-k="${key + '|' + i + '|done'}" aria-pressed="${row.done ? 'true' : 'false'}" aria-label="${'Set ' + n + ' done'}"></button>
      <div class="setrow-rir"><span class="setrow-rir-label" aria-hidden="true">RIR</span><div class="chip-group rir" role="group" aria-label="${'Reps in reserve, set ' + n}">${[0, 1, 2, 3, 4].map(v => html`<button type="button" class="chip chip-sm" data-action="rir" data-v="${v}" data-k="${key + '|' + i + '|rir' + v}" aria-pressed="${row.rir === v || (v === 4 && num(row.rir) && row.rir > 4) ? 'true' : 'false'}">${v === 4 ? '4+' : String(v)}</button>`)}</div></div>
    </div>`;
  }
  function advice(m, r) {
    const it = r.item, lg = G(), out = [];
    const slot = r.plan ? r.plan.slot : null;
    if (it.pain) {
      const b = lg.backOffAdvice(it);
      out.push(html`<div class="banner banner-warn today-banner">${icon('alert', 20)}<div class="banner-text"><strong>${b.title}.</strong> ${b.text}
        ${b.prevId && slot ? html`<div class="today-banner-acts"><button type="button" class="btn btn-secondary btn-sm" data-action="dropBack" data-to="${b.prevId}" data-k="${r.key + '|drop'}">${icon('arrow-down', 16)}Drop back to ${exName(b.prevId)}</button></div>`
          : html`<div class="today-banner-acts">${slot && !r.alt ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="painSwap" data-k="${r.key + '|pswap'}">${icon('swap', 16)}Swap exercise</button>` : ''}<button type="button" class="btn btn-secondary btn-sm" data-action="painTarget" data-k="${r.key + '|ptarget'}">${icon('target', 16)}Edit target</button></div>`}</div></div>`);
    }
    if (!it.pain && itemDone(it) && doneCount(it) >= rowsOf(it).length) {
      const a = lg.moveUpAdvice(it);
      const dk = 'today-notyet:' + m.date + ':' + (slot || r.key);
      if (a.ready && a.nextId && !isDismissed(dk)) {
        out.push(html`<div class="banner banner-success today-banner">${icon('arrow-up', 20)}<div class="banner-text"><strong>Every set hit the top of the range.</strong> Ready for ${exName(a.nextId)}?
          <div class="today-banner-acts">${slot ? html`<button type="button" class="btn btn-primary btn-sm" data-action="moveUp" data-to="${a.nextId}" data-k="${r.key + '|up'}">${icon('arrow-up', 16)}Move up</button>` : html`<button type="button" class="btn btn-secondary btn-sm" data-action="open" data-id="${a.nextId}" data-k="${r.key + '|see'}">See ${exName(a.nextId)}</button>`}<button type="button" class="btn btn-plain btn-sm" data-action="notYet" data-k="${r.key + '|notyet'}">Not yet</button></div></div></div>`);
      } else if (a.ready && !a.nextId) {
        out.push(html`<div class="banner banner-success today-banner">${icon('target', 20)}<div class="banner-text"><strong>${a.title}.</strong> ${a.text}</div></div>`);
      } else if (!a.ready && a.text && a.title === 'Not yet' && it.target) {
        out.push(html`<p class="today-quiet">${icon('target', 15)}<span>${a.text}</span></p>`);
      }
    }
    const note = lg.effortNote(it);
    if (note) out.push(html`<p class="today-quiet">${icon('info', 15)}<span>${note}</span></p>`);
    return out;
  }

  /* ----- foot: add exercise, note, finish */
  function foot(m) {
    const note = m.session && typeof m.session.note === 'string' ? m.session.note : '';
    return html`<div class="today-foot">
      <button type="button" class="btn btn-secondary btn-block today-add" data-action="addEx" data-k="addEx">${icon('plus', 18)}Add exercise</button>
      <label class="field today-note"><span class="field-label">Session note</span>
        <textarea class="textarea" data-input="snote" data-k="snote" data-sid="${m.session ? m.session.id : ''}" data-date="${m.date}" rows="3" placeholder="How did it feel? Anything to remember next time?">${note}</textarea>
        <span class="field-hint">Saved as you type. Any language is fine.</span></label>
      <button type="button" class="btn btn-primary btn-lg btn-block today-finish" data-action="finish" data-k="finish">${icon('check', 20)}Finish session</button>
    </div>`;
  }

  /* ----- finished */
  function summary(m, s) {
    const lg = G(), st = lg.sessionStats(s, m.srcDay || undefined);
    const earlier = m.sessions.filter(x => x.id !== s.id && x.date <= s.date);
    const pbs = [], ups = [], seen = new Set();
    (s.items || []).forEach(it => {
      if (!isObj(it) || it.skipped) return;
      const id = it.exerciseId;
      if (!seen.has(id)) {
        seen.add(id);
        const vals = [];
        s.items.forEach(x => { if (isObj(x) && x.exerciseId === id) rowsOf(x).forEach(rw => { if (rw.done && num(rw.value) && rw.value > 0) vals.push(rw.value); }); });
        if (vals.length) {
          const top = Math.max.apply(null, vals);
          const was = lg.best(earlier, id);
          if (was && top > was.value) pbs.push({ id, top, was: was.value, unit: unitOf(it) });
        }
      }
      const a = lg.moveUpAdvice(it);
      if (a.ready && a.nextId) {
        /* the plan slot already holds the next step: the user moved up, so do not ask again */
        const f = typeof it.slot === 'string' ? lg.findItem(m.plans, it.slot) : null;
        if (!(f && f.item && f.item.exerciseId === a.nextId)) ups.push({ id, next: a.nextId });
      }
    });
    return { st, pbs, ups };
  }
  function summaryLine(sum) {
    const bits = [sum.st.setsLogged + (sum.st.setsLogged === 1 ? ' set' : ' sets') + ' done'];
    if (sum.st.durationMin != null) bits.push(sum.st.durationMin < 1 ? 'under a minute' : 'in ' + sum.st.durationMin + ' min');
    let t = bits.join(' ') + '.';
    if (sum.pbs.length) t += ' ' + sum.pbs.length + (sum.pbs.length === 1 ? ' new best.' : ' new bests.');
    if (sum.ups.length) t += ' ' + sum.ups.length + (sum.ups.length === 1 ? ' exercise is' : ' exercises are') + ' ready to move up.';
    return t;
  }
  function finishedBody(m) {
    const s = m.session, sum = summary(m, s);
    const rows = m.entries.map(r => {
      if (r.type === 'routine' || r.type === 'drill') {
        const checks = checksOf(s);
        const on = r.type === 'drill' ? checks[r.plan.slot] === true
          : checks[r.plan.slot] === true || (r.entry.drills.length > 0 && r.entry.drills.every(d => checks[d.key] === true));
        const nm = r.type === 'drill' ? exName(r.plan.exerciseId) : (r.entry.routine && r.entry.routine.name) || 'Routine';
        return html`<div class="list-row${on ? '' : ' is-muted'}"><span class="list-row-lead plain">${icon(r.type === 'drill' ? 'timer' : 'flame', 22)}</span><span class="list-row-main"><span class="list-row-title">${nm}</span><span class="list-row-sub">${on ? 'Done' : 'Not ticked'}</span></span>${on ? html`<span class="list-row-trail today-ok">${icon('check', 20)}</span>` : ''}</div>`;
      }
      const it = r.item, done = rowsOf(it).filter(x => x.done && num(x.value));
      const unit = unitOf(it);
      const rirs = done.filter(x => num(x.rir)).map(x => x.rir);
      const sub = it.skipped ? 'Skipped' : done.length ? valuesText(done, unit) + (rirs.length ? ' \u00b7 RIR ' + fmt.rir(Math.round(rirs.reduce((a, b) => a + b, 0) / rirs.length * 10) / 10) : '') : 'No sets logged';
      const known = !!A.exercise(it.exerciseId);
      const inner = html`<span class="list-row-lead">${A.figure.thumb(it.exerciseId, { size: 48 })}</span><span class="list-row-main"><span class="list-row-title">${exName(it.exerciseId)}${it.pain ? html` <span class="badge badge-danger">Pain</span>` : ''}</span><span class="list-row-sub">${sub}</span></span>${itemDone(it) && !it.skipped ? html`<span class="list-row-trail today-ok">${icon('check', 20)}</span>` : ''}`;
      return known ? html`<button type="button" class="list-row${it.skipped || !done.length ? ' is-muted' : ''}" data-action="open" data-id="${it.exerciseId}">${inner}</button>` : html`<div class="list-row is-muted">${inner}</div>`;
    });
    return html`<div class="banner banner-success today-complete">${icon('check', 20)}<div class="banner-text"><strong>Session complete.</strong> ${summaryLine(sum)}
        <div class="today-banner-acts"><button type="button" class="btn btn-secondary btn-sm" data-action="keepEditing" data-k="keepEditing">${icon('edit', 16)}Keep editing</button><button type="button" class="btn btn-plain btn-sm" data-action="showSummary" data-k="showSummary">See summary</button></div></div></div>
      ${rows.length ? html`<div class="list">${rows}</div>` : ''}
      ${s.note ? html`<div class="card"><div class="card-title">Session note</div><p class="today-prewrap">${s.note}</p></div>` : ''}`;
  }

  /* ============================================================== partial repaint (one card + the top) */
  function repaint(key) {
    if (!root || !root.isConnected) return;
    const fk = focusKey();
    const m = model();
    const row = locate(m, key);
    const old = root.querySelector('[data-card="' + CSS.escape(key) + '"]');
    if (!row || !old || m.finished) { A.refresh(); return; }
    const tmp = document.createElement('div');
    tmp.innerHTML = String(rowHtml(m, row));
    if (tmp.firstElementChild) old.replaceWith(tmp.firstElementChild);
    const topEl = root.querySelector('[data-region="top"]');
    if (topEl) topEl.innerHTML = String(top(m));
    const wel = root.querySelector('.today-welcome');
    if (wel && m.sessions.length) wel.remove();
    BLOCKS.forEach(b => {
      const el = root.querySelector('[data-aside="' + b[0] + '"]');
      if (!el) return;
      const work = m.entries.filter(r => r.block === b[0] && r.type === 'work' && !r.item.skipped);
      el.textContent = work.length ? asideText(work) : '';
    });
    restoreFocus(fk);
    const nx = upNextId(m);
    if (nx !== ui.upNext) { ui.upNext = nx; A.refresh('detail'); }
  }

  /* ============================================================== events */
  function bind(el) {
    A.actions(el, handlers);
    if (ui.bound.has(el)) return;
    ui.bound.add(el);
    el.addEventListener('change', ev => {
      const t = ev.target;
      if (!t || !t.getAttribute) return;
      if (t.getAttribute('data-input') === 'value') commitValue(t);
      else if (t.getAttribute('data-input') === 'snote') flushNote();
    });
    el.addEventListener('input', ev => {
      const t = ev.target;
      if (t && t.getAttribute && t.getAttribute('data-input') === 'snote') {
        clearTimeout(ui.noteTimer);
        ui.noteTimer = setTimeout(flushNote, 700);
      }
    });
    el.addEventListener('keydown', ev => {
      const t = ev.target;
      if (ev.key === 'Enter' && t && t.getAttribute && t.getAttribute('data-input') === 'value') { ev.preventDefault(); t.blur(); }
    });
    el.addEventListener('focusin', ev => {
      const t = ev.target;
      if (t && t.classList && t.classList.contains('is-suggested')) { try { t.select(); } catch (e) { /* ignore */ } }
    });
  }

  function cardKey(node) { const c = node.closest('[data-card]'); return c ? c.getAttribute('data-card') : null; }
  function rowIndex(node) { const r = node.closest('[data-row]'); return r ? Number(r.getAttribute('data-row')) : -1; }

  /* a typed value: saved at once, no re-render (a click that caused the blur still lands on its target) */
  function commitValue(input) {
    const key = cardKey(input), i = rowIndex(input);
    const digits = String(input.value || '').replace(/[^0-9]/g, '');
    const v = digits === '' ? null : Math.max(0, Math.min(9999, parseInt(digits, 10)));
    const x = live(key);
    if (!x) return;
    const row = rowsOf(x.item)[i];
    if (!row) return;
    if (row.value === v) { input.value = v == null ? input.value : String(v); return; }
    row.value = v;
    save(x.session);
    if (v == null) {
      const s = suggestion(x.row, lastFor(x.m, x.item.exerciseId), i);
      input.value = s == null ? '' : String(s);
      input.classList.add('is-suggested');
    } else {
      input.value = String(v);
      input.classList.remove('is-suggested');
    }
    const unitEl = input.parentNode && input.parentNode.querySelector('.stepper-unit');
    if (unitEl) unitEl.textContent = unitShort(unitOf(x.item), v);
  }

  function flushNote() {
    clearTimeout(ui.noteTimer);
    ui.noteTimer = 0;
    if (!root) return;
    const ta = root.querySelector('[data-input="snote"]');
    if (!ta) return;
    /* the note belongs to the session (or date) it was rendered for, even if the plan or date changed since */
    const val = ta.value;
    const sid = ta.getAttribute('data-sid');
    const date = ta.getAttribute('data-date');
    let s = sid ? S().get('sessions', sid) : null;
    if (sid && !s) return;
    if (!s) {
      if (!val.trim() || !date || date > A.today()) return;
      s = A.session.ensure(date);
      ta.setAttribute('data-sid', s.id);
    }
    if ((s.note || '') === val) return;
    s.note = val;
    save(s);
  }

  function withSet(btn, fn) {
    const key = cardKey(btn), i = rowIndex(btn);
    const x = live(key);
    if (!x) return;
    const row = rowsOf(x.item)[i];
    if (!row) return;
    const r = fn(row, x, i);
    if (r === false) return;
    save(x.session);
    repaint(key);
  }
  function withItem(btn, fn, full) {
    const key = cardKey(btn);
    const x = live(key);
    if (!x) return;
    if (fn(x.item, x) === false) return;
    save(x.session);
    if (full) A.refresh(); else repaint(key);
  }
  function step(btn, d) {
    withSet(btn, (row, x, i) => {
      const base = num(row.value) ? row.value : suggestion(x.row, lastFor(x.m, x.item.exerciseId), i);
      row.value = Math.max(0, Math.min(9999, Math.round((num(base) ? base : 0) + d)));
    });
  }
  function unfinishedLeft(session) {
    let n = 0;
    (session.items || []).forEach(it => { if (isObj(it) && !it.skipped) rowsOf(it).forEach(r => { if (!r.done) n++; }); });
    return n;
  }
  function restLabel(m, key) {
    const row = locate(m, key);
    if (row) {
      const rows = rowsOf(row.item), next = rows.findIndex(r => !r.done);
      if (next >= 0) return exName(row.item.exerciseId) + ', set ' + (next + 1) + ' of ' + rows.length;
    }
    const nx = m.entries.find(r => r.type === 'work' && !r.item.skipped && rowsOf(r.item).some(x => !x.done));
    return nx ? 'Next: ' + exName(nx.item.exerciseId) : '';
  }

  const handlers = {
    open(b) { const id = b.getAttribute('data-id'); if (id) A.open('exercise', id); },
    settings() { A.settings.open(); },
    date(b) {
      flushNote();
      const d = b.getAttribute('data-date');
      A.state.todayDate = d === A.today() ? null : d;
      A.state.todaySessionId = null;
      A.refresh();
    },
    gotoday() { flushNote(); A.state.todayDate = null; A.state.todaySessionId = null; A.refresh(); },
    welcomeOff() { setDismissed('today-welcome'); A.refresh('screen'); },
    goldenOff() { setDismissed('today-golden:' + selDate()); A.refresh('screen'); },
    rirInfo() { glossary(/^RIR/); },
    logAnyway() {
      const s = liveSession();
      if (!s) return;
      A.refresh();
      A.toast('Session started. Add an exercise to log it.');
    },
    /* "Start that session": the session the plan has today, while an earlier one of today is on screen. The earlier
       one stays as it is (Progress lists it); the new one is opened like "Edit this session" opens one, so it is on
       screen before anything is ticked in it. Once it has something in it, it is today's session by itself. */
    planDay() {
      flushNote();
      const date = selDate();
      const hit = date === A.today() ? G().dayFor(S().data.plans, date) : null;
      const day = hit && hit.day && Array.isArray(hit.day.items) && hit.day.items.length ? hit.day : null;
      if (!day) { A.refresh(); return; }
      const earlier = A.session.find(date);               // the session on screen until now
      let s = null;                                       // the one begun before and left empty, when there is one
      S().sessions().forEach(x => { if (x.date === date && x.dayId === day.id && (!s || (Number(x.updatedAt) || 0) >= (Number(s.updatedAt) || 0))) s = x; });
      if (!s) s = A.session.save(G().newSession({ id: S().uid('s'), date, programme: hit.programme, day, now: Date.now() }));
      A.showDay(null, s.id);
      if (earlier && earlier.id === s.id) return;         // a second press: it is on screen already
      /* Progress lists sessions with something in them: only then is there something to point to */
      A.toast('Started ' + day.title + '.' + (earlier && earlier.id !== s.id && !G().isEmpty(earlier) ? ' What you logged earlier today is in Progress.' : ''));
    },
    expand(b) {
      const key = cardKey(b), k = selDate() + '|' + key;
      if (ui.expanded.has(k)) ui.expanded.delete(k); else ui.expanded.add(k);
      repaint(key);
    },
    tickRoutine(b) {
      withItemCheck(b, (checks, r) => {
        const on = checks[r.plan.slot] === true || r.entry.drills.every(d => checks[d.key] === true);
        if (on) { delete checks[r.plan.slot]; r.entry.drills.forEach(d => { delete checks[d.key]; }); } else checks[r.plan.slot] = true;
      });
    },
    tickDrill(b) {
      const dk = b.getAttribute('data-dk');
      withItemCheck(b, (checks, r) => {
        const wasAll = checks[r.plan.slot] === true;
        if (wasAll) { r.entry.drills.forEach(d => { checks[d.key] = true; }); delete checks[r.plan.slot]; }
        if (checks[dk] === true) delete checks[dk]; else checks[dk] = true;
      });
    },
    tickAll(b) { withItemCheck(b, (checks, r) => { r.entry.drills.forEach(d => { checks[d.key] = true; }); checks[r.plan.slot] = true; }); },
    tickItem(b) { withItemCheck(b, (checks, r) => { if (checks[r.plan.slot] === true) delete checks[r.plan.slot]; else checks[r.plan.slot] = true; }); },
    dec(b) { step(b, -1); },
    inc(b) { step(b, 1); },
    rir(b) {
      const v = Number(b.getAttribute('data-v'));
      withSet(b, row => { row.rir = row.rir === v ? null : v; });
    },
    done(b) {
      const key = cardKey(b);
      let started = false;
      withSet(b, (row, x, i) => {
        if (row.done) { row.done = false; return; }
        let v = num(row.value) ? row.value : suggestion(x.row, lastFor(x.m, x.item.exerciseId), i);
        if (!num(v)) {
          A.toast('Enter how many ' + (unitOf(x.item) === 'sec' ? 'seconds' : 'reps') + ' you did first.');
          const inp = b.closest('[data-row]').querySelector('[data-input="value"]');
          if (inp) inp.focus();
          return false;
        }
        row.value = v;
        row.done = true;
        started = true;
      });
      if (!started) return;
      const m = model();
      if (!m.session) return;
      if (unfinishedLeft(m.session) > 0) {
        const row = locate(m, key);
        const t = row && row.item.target;
        const ex = row && A.exercise(row.item.exerciseId);
        const sec = t && num(t.restSec) ? t.restSec : (ex && ex.dosage && Array.isArray(ex.dosage.restSec) ? ex.dosage.restSec[1] : 90);
        if (sec > 0) A.timer.rest(sec, { label: restLabel(m, key) });
      } else {
        A.toast('That was the last set. Finish the session when you are ready.');
      }
    },
    async watch(b) {
      const key = cardKey(b), i = rowIndex(b);
      const m = model();
      const row = locate(m, key);
      if (!row) return;
      const r = row.item.target && row.item.target.range;
      const res = await A.timer.hold({ label: exName(row.item.exerciseId) + ', set ' + (i + 1), targetSec: Array.isArray(r) && num(r[1]) ? r[1] : undefined });
      if (!res || !num(res.elapsed)) return;
      const x = live(key);
      if (!x) return;
      const set = rowsOf(x.item)[i];
      if (!set) return;
      set.value = Math.max(0, Math.round(res.elapsed));
      save(x.session);
      repaint(key);
    },
    addSet(b) { withItem(b, it => { if (!Array.isArray(it.sets)) it.sets = []; it.sets.push(emptyRow()); }); },
    removeSet(b) {
      withItem(b, it => {
        const rows = it.sets;
        if (!Array.isArray(rows) || rows.length < 2 || rows[rows.length - 1].done) return false;
        rows.pop();
      });
    },
    pain(b) { withItem(b, it => { it.pain = !it.pain; }); },
    unskip(b) { withItem(b, it => { it.skipped = false; }); },
    moveUp(b) { planSwap(cardKey(b), b.getAttribute('data-to'), 'up'); },
    dropBack(b) { planSwap(cardKey(b), b.getAttribute('data-to'), 'down'); },
    painSwap(b) { swapSheet(cardKey(b)); },
    painTarget(b) { targetSheet(cardKey(b)); },
    notYet(b) {
      const key = cardKey(b), m = model(), row = locate(m, key);
      if (!row) return;
      setDismissed('today-notyet:' + m.date + ':' + (row.plan ? row.plan.slot : key));
      repaint(key);
    },
    more(b) { overflow(cardKey(b)); },
    addEx() { addExercise(); },
    finish() { finish(); },
    keepEditing() {
      const s = A.session.find(selDate());
      if (!s) return;
      s.finishedAt = null;
      save(s);
      A.refresh();
    },
    showSummary() { const m = model(); if (m.session) summarySheet(m, m.session); }
  };

  function withItemCheck(btn, fn) {
    const key = cardKey(btn);
    if (!liveSession()) return;
    const m = model();
    const r = locate(m, key);
    if (!r || !m.session) return;
    if (!isObj(m.session.checks)) m.session.checks = {};
    fn(m.session.checks, r);
    save(m.session);
    repaint(key);
  }

  /* ============================================================== sheets */
  function glossary(re) {
    const g = (L().GLOSSARY || []).find(x => re.test(x.term));
    if (!g) return;
    A.sheet({ title: g.term, body: html`<div class="today-sheet"><p class="today-sheet-text">${g.text}</p></div>`, actions: [{ label: 'Got it', kind: 'primary' }] });
  }

  function overflow(key) {
    const m = model();
    const r = locate(m, key);
    if (!r) return;
    const it = r.item, name = exName(it.exerciseId);
    const slot = r.plan ? r.plan.slot : null;
    const planNow = slot ? G().findItem(m.plans, slot) : null;
    const ops = [];
    if (r.plan && r.plan.altExerciseId && !r.alt && !doneCount(it) && !it.skipped && A.exercise(r.plan.altExerciseId)) {
      ops.push(['alt', 'swap', altPhrase(r.plan.exerciseId, r.plan.altExerciseId), 'For this session only. Your plan stays the same.']);
    }
    if (r.alt && !doneCount(it)) ops.push(['unalt', 'undo', 'Back to ' + exName(r.plan.exerciseId) + ' today', 'Use the exercise from your plan again.']);
    if (planNow && !r.alt) ops.push(['swap', 'swap', 'Swap exercise in my plan\u2026', 'Pick another ' + A.cat(it.exerciseId).label.toLowerCase() + ' exercise for this slot.']);
    if (planNow && !r.alt) ops.push(['target', 'target', 'Edit target\u2026', 'Sets, range and rest for this slot in your plan.']);
    else ops.push(['target', 'target', 'Edit today\u2019s target\u2026', 'Sets, range and rest for this session.']);
    ops.push(it.skipped ? ['unskip', 'undo', 'Unskip', 'Bring it back into today\u2019s session.'] : ['skip', 'close', 'Skip today', 'It stays in your plan for next time.']);
    ops.push(['note', 'note', it.note ? 'Edit your note' : 'Add a note', 'Only for this session. Any language is fine.']);
    if (planNow && !r.alt) ops.push(['remove', 'trash', 'Remove from my plan\u2026', 'Takes it out of ' + planNow.day.title + '.']);
    else if (r.extra || r.alt) ops.push(['drop', 'trash', 'Remove from today', 'Takes it out of this session.']);
    if (m.future) return;
    A.sheet({
      title: name, sub: targetBits(it.target, r.plan).join(' \u00b7 '),
      body(bodyEl, h) {
        bodyEl.innerHTML = String(html`<div class="today-sheet today-menu" role="menu">${ops.map(o => html`<button type="button" class="pick-row today-menu-row${o[1] === 'trash' ? ' is-danger' : ''}" role="menuitem" data-op="${o[0]}"><span class="today-menu-icon">${icon(o[1], 20)}</span><span class="pick-row-main"><span class="pick-row-label">${o[2]}</span><span class="pick-row-sub">${o[3]}</span></span></button>`)}</div>`);
        bodyEl.addEventListener('click', ev => {
          const b = ev.target.closest && ev.target.closest('[data-op]');
          if (!b) return;
          h.close();
          try { menuOp(b.getAttribute('data-op'), key); } catch (e) { console.error('[CaliLog] today menu failed', e); A.toast('Something went wrong there. Please try again.', { error: true }); }
        });
      },
      actions: [{ label: 'Cancel', kind: 'plain' }]
    });
  }
  function altPhrase(fromId, altId) {
    const a = A.exercise(fromId), b = A.exercise(altId);
    const alt = b ? b.name : altId;
    const missing = a && b ? (a.equipment || []).filter(q => (b.equipment || []).indexOf(q) < 0) : [];
    if (missing.length) return 'No ' + (EQUIP_WORD[missing[0]] || missing[0]) + '? Use ' + lower(alt) + ' today';
    return 'Use ' + lower(alt) + ' instead today';
  }
  function lower(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }

  function menuOp(op, key) {
    const m = model(), r = locate(m, key);
    if (!r) return;
    const slot = r.plan ? r.plan.slot : null;
    if (op === 'alt') {
      const x = live(key);
      if (!x) return;
      const s = x.session, it = x.item, altId = r.plan.altExerciseId;
      const at = s.items.indexOf(it);
      it.skipped = true;
      const fresh = { slot: null, altOf: slot, exerciseId: altId, target: it.target ? copy(it.target) : null, sets: rowsOf(it).map(() => emptyRow()), pain: false, note: '', skipped: false };
      if (!fresh.sets.length) fresh.sets.push(emptyRow());
      s.items.splice(at + 1, 0, fresh);
      save(s);
      A.refresh();
      A.toast('Using ' + exName(altId) + ' today. Your plan stays the same.');
    } else if (op === 'unalt') {
      const x = live(key);
      if (!x || doneCount(x.item)) return;
      const s = x.session;
      s.items.splice(s.items.indexOf(x.item), 1);
      const orig = s.items.find(i => isObj(i) && i.slot === slot);
      if (orig) orig.skipped = false;
      save(s);
      A.refresh();
    } else if (op === 'skip' || op === 'unskip') {
      withItemKey(key, it => { it.skipped = op === 'skip'; });
    } else if (op === 'note') {
      noteSheet(key);
    } else if (op === 'swap') {
      swapSheet(key);
    } else if (op === 'target') {
      targetSheet(key);
    } else if (op === 'remove') {
      removeFromPlan(key);
    } else if (op === 'drop') {
      const x = live(key);
      if (!x) return;
      const s = x.session, idx = s.items.indexOf(x.item);
      const go = () => {
        const saved = copy(x.item);
        s.items.splice(idx, 1);
        if (x.row.alt) { const orig = s.items.find(i => isObj(i) && i.slot === slot); if (orig) orig.skipped = false; }
        save(s);
        A.refresh();
        A.toast(exName(saved.exerciseId) + ' removed from this session.', { action: { label: 'Undo', onTap() {
          const cur = A.session.find(s.date);
          if (!cur) return;
          cur.items.splice(Math.min(idx, cur.items.length), 0, saved);
          save(cur);
          A.refresh();
        } } });
      };
      if (doneCount(x.item)) {
        A.confirm({ title: 'Remove ' + exName(x.item.exerciseId) + '?', text: 'Its logged sets are removed from this session.', ok: 'Remove', danger: true }).then(ok => { if (ok) go(); });
      } else go();
    }
  }
  function withItemKey(key, fn) {
    const x = live(key);
    if (!x) return;
    fn(x.item, x);
    save(x.session);
    A.refresh();
  }

  function noteSheet(key) {
    const m = model(), r = locate(m, key);
    if (!r) return;
    let timer = 0;
    const flush = ta => {
      clearTimeout(timer);
      timer = 0;
      if ((r.item.note || '') === ta.value) return;
      const x = live(key);
      if (!x || (x.item.note || '') === ta.value) return;
      r.item = x.item;
      x.item.note = ta.value;
      save(x.session);
    };
    let taRef = null;
    A.sheet({
      title: 'Note for ' + exName(r.item.exerciseId), sub: 'Only for this session. Any language is fine.',
      body(bodyEl) {
        bodyEl.innerHTML = String(html`<div class="today-sheet"><label class="field"><span class="sr-only">Note</span><textarea class="textarea today-sheet-note" rows="4" placeholder="For example: left wrist a bit stiff today">${r.item.note || ''}</textarea></label></div>`);
        taRef = bodyEl.querySelector('textarea');
        taRef.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => flush(taRef), 500); });
        setTimeout(() => { if (taRef && taRef.isConnected) taRef.focus(); }, 30);
      },
      actions: [{ label: 'Done', kind: 'primary' }],
      onClose() { if (taRef) flush(taRef); repaint(key); }
    });
  }

  function swapSheet(key) {
    const m = model(), r = locate(m, key);
    if (!r || !r.plan) return;
    const cur = r.plan.exerciseId, ex = A.exercise(cur);
    const catId = A.cat(cur).id;
    const line = L().chain(cur);
    const pool = A.exercises().filter(e => e.kind === 'work' && e.id !== cur && (e.category === catId || line.indexOf(e.id) >= 0));
    const inLine = line.filter(id => id !== cur).map(id => pool.find(e => e.id === id)).filter(Boolean);
    const rest = pool.filter(e => line.indexOf(e.id) < 0);
    const myIdx = line.indexOf(cur);
    const options = inLine.map(e => ({ value: e.id, label: e.name, sub: (line.indexOf(e.id) < myIdx ? 'Easier' : 'Harder') + ' step in the same line \u00b7 level ' + e.level }))
      .concat(rest.map(e => ({ value: e.id, label: e.name, sub: (e.custom ? 'Your own exercise' : 'Level ' + e.level) + ' \u00b7 ' + fmt.range(e.dosage.range, e.unit, e.perSide) })));
    if (!options.length) { A.toast('There is nothing else in this category to swap in.'); return; }
    A.pick({ title: 'Swap ' + (ex ? ex.name : cur) + ' for', sub: 'Your own progression line comes first.', options }).then(to => { if (to) planSwap(key, to, 'swap'); });
  }

  /* Move up / drop back / swap: changes the PLAN, asks one slot or every matching slot, offers Undo. */
  function planSwap(key, toId, why) {
    const m = model(), r = locate(m, key);
    if (!r || !r.plan || !toId) return;
    const slot = r.plan.slot;
    const plans = S().data.plans, lg = G();
    const f = lg.findItem(plans, slot);
    const to = A.exercise(toId);
    if (!f || !to) return;
    const fromId = f.item.exerciseId, fromName = exName(fromId);
    const same = (f.programme.days || []).reduce((n, d) => n + (d.items || []).filter(i => isObj(i) && !('routine' in i) && i.exerciseId === fromId).length, 0);
    const ask = same > 1
      ? A.pick({
        title: (why === 'up' ? 'Move up to ' : why === 'down' ? 'Drop back to ' : 'Swap in ') + to.name,
        sub: 'Today\u2019s logged sets stay as they are.',
        options: [
          { value: 'one', label: 'Only this slot', sub: f.day.title },
          { value: 'all', label: 'Every ' + fromName + ' in ' + f.programme.name, sub: same + ' slots use it' }
        ]
      })
      : Promise.resolve('one');
    ask.then(choice => {
      if (!choice) return;
      const before = copy(plans);
      const changed = lg.swapExercise(plans, slot, toId, { allMatching: choice === 'all', exercise: to });
      if (!changed.length) { A.toast('Your plan already uses ' + to.name + '.'); return; }
      S().save('plans');
      A.refresh();
      const where = changed.length > 1 ? ' in ' + changed.length + ' slots' : '';
      const msg = why === 'up' ? 'Moved up to ' + to.name + where + '. It starts next session.'
        : why === 'down' ? 'Dropped back to ' + to.name + where + '.' : to.name + ' is in your plan now' + where + '.';
      A.toast(msg, { action: { label: 'Undo', onTap() { undoSwap(before, changed, fromName, toId); } } });
    });
  }
  /* Undo for a swap and for "Remove from my plan". Only what that action changed is put back, into the plan as it is
     NOW (CaliLogic.restoreSwap / restoreItem work from the copy taken before the action). The whole earlier plan is
     never copied back: a change from the other device that arrived since would be undone with it, on both devices.
     A slot that no longer holds what the swap put in (removed, or swapped again on the other device) is left alone. */
  function undoSwap(before, slots, name, toId) {
    const back = G().restoreSwap(S().data.plans, before, slots, toId);
    if (!back.length) { A.toast('That slot has changed since, so there was nothing to undo.'); return; }
    S().save('plans');
    A.refresh();
    A.toast(name + ' is back in your plan' + (back.length > 1 ? ' in ' + back.length + ' slots.' : '.'));
  }
  function undoRemove(before, slot, name) {
    if (!G().restoreItem(S().data.plans, before, slot)) {
      A.toast(G().findItem(S().data.plans, slot) ? name + ' is already back in your plan.' : name + ' could not be put back: its day is no longer in your plan.');
      return;
    }
    S().save('plans');
    A.refresh();
    A.toast(name + ' is back in your plan.');
  }

  function targetSheet(key) {
    const m = model(), r = locate(m, key);
    if (!r) return;
    const slot = r.plan && !r.alt ? r.plan.slot : null;
    const f = slot ? G().findItem(m.plans, slot) : null;
    const t = (f ? f.item : r.item.target) || {};
    const unit = (f ? f.item.unit : t.unit) === 'sec' ? 'sec' : 'reps';
    const sets = Array.isArray(t.sets) ? t.sets : [3, 3];
    const range = Array.isArray(t.range) ? t.range : (unit === 'sec' ? [20, 30] : [8, 12]);
    const rest = num(t.restSec) ? t.restSec : 90;
    const u = unit === 'sec' ? 'seconds' : 'reps';
    const field = (name, label, v) => html`<label class="field"><span class="field-label">${label}</span><input class="input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" data-f="${name}" value="${v}"></label>`;
    A.sheet({
      title: 'Target for ' + exName(r.item.exerciseId),
      sub: f ? 'Changes this slot in ' + f.day.title + '. Sets you have already logged stay as they are.' : 'For this session only.',
      body: html`<div class="today-sheet today-target">
        <div class="today-target-grid">${field('s0', 'Sets, at least', sets[0])}${field('s1', 'Sets, at most', sets[1] != null ? sets[1] : sets[0])}</div>
        <div class="today-target-grid">${field('r0', 'Range from (' + u + ')', range[0])}${field('r1', 'Range to (' + u + ')', range[1])}</div>
        <div class="today-target-grid">${field('rest', 'Rest (seconds)', rest)}<span></span></div>
        <p class="today-target-msg" role="alert" hidden></p></div>`,
      actions: [{
        label: 'Save target', kind: 'primary', onTap(h) {
          const get = n => { const d = String((h.body.querySelector('[data-f="' + n + '"]') || {}).value || '').replace(/[^0-9]/g, ''); return d === '' ? null : parseInt(d, 10); };
          let s0 = get('s0'), s1 = get('s1'), r0 = get('r0'), r1 = get('r1');
          const rs = get('rest');
          const msg = h.body.querySelector('.today-target-msg');
          if (!s0 || !r0 || rs == null || s0 > 20) { msg.textContent = 'Enter whole numbers: at least 1 set (up to 20), a range from 1, and rest in seconds.'; msg.hidden = false; return false; }
          if (!s1) s1 = s0;
          if (!r1) r1 = r0;
          if (s1 < s0) { const k = s0; s0 = s1; s1 = k; }
          if (r1 < r0) { const k = r0; r0 = r1; r1 = k; }
          applyTarget(key, f ? slot : null, [s0, s1], [r0, r1], rs);
          return true;
        }
      }, { label: 'Cancel', kind: 'plain' }]
    });
  }
  function applyTarget(key, slot, sets, range, restSec) {
    const restTxt = restSec >= 60 && restSec % 60 === 0 ? (restSec / 60) + ' min' : restSec + 's';
    if (slot) {
      G().updateItem(S().data.plans, slot, { sets, range, restSec, rest: restTxt });
      S().save('plans');
    }
    const cur = A.session.find(selDate());
    const m = model(), r = locate(m, key);
    if (cur && r && !r.virtual && !m.finished) {
      const it = r.item;
      if (!isObj(it.target)) it.target = { unit: unitOf(it), rir: null, perSide: false };
      it.target.sets = sets.slice();
      it.target.range = range.slice();
      it.target.restSec = restSec;
      if (!Array.isArray(it.sets)) it.sets = [];
      while (it.sets.length < sets[0]) it.sets.push(emptyRow());
      while (it.sets.length > Math.max(1, sets[0])) {
        const last = it.sets[it.sets.length - 1];
        if (!isObj(last) || last.done || num(last.value)) break;
        it.sets.pop();
      }
      save(cur);
    }
    A.refresh();
    A.toast(slot ? 'Target saved in your plan.' : 'Target saved for this session.');
  }

  function removeFromPlan(key) {
    const m = model(), r = locate(m, key);
    if (!r || !r.plan) return;
    const slot = r.plan.slot, f = G().findItem(m.plans, slot);
    if (!f) return;
    const name = exName(f.item.exerciseId);
    A.confirm({ title: 'Remove ' + name + ' from your plan?', text: 'It comes out of ' + f.day.title + ' in ' + f.programme.name + '. Sets you have logged stay in your history.', ok: 'Remove', danger: true })
      .then(ok => {
        if (!ok) return;
        const before = copy(S().data.plans);
        if (!G().removeItem(S().data.plans, slot)) return;
        S().save('plans');
        A.refresh();
        A.toast(name + ' removed from your plan.', { action: { label: 'Undo', onTap() { undoRemove(before, slot, name); } } });
      });
  }

  /* ----- add exercise */
  function addExercise() {
    if (selDate() > A.today()) { A.toast('You can log this day when it comes. For now it is a preview.'); return; }
    const all = A.exercises().filter(e => e.kind === 'work');
    const cats = (L().CATEGORIES || []).filter(c => all.some(e => e.category === c.id));
    let catSel = 'all';
    A.sheet({
      title: 'Add an exercise', sub: 'For this session only. Your plan stays the same.', wide: true,
      body(bodyEl, h) {
        bodyEl.innerHTML = String(html`<div class="today-sheet today-addsheet">
          <label class="today-search">${icon('search', 18)}<span class="sr-only">Search exercises</span><input class="input" type="search" placeholder="Search exercises" autocomplete="off" data-f="q"></label>
          <div class="chip-group scroll" role="group" aria-label="Category"><button type="button" class="chip chip-sm" data-cat="all" aria-pressed="true">All</button>${cats.map(c => html`<button type="button" class="chip chip-sm" data-cat="${c.id}" aria-pressed="false">${c.label}</button>`)}</div>
          <div class="list today-addlist">${all.map(e => html`<button type="button" class="list-row" data-add="${e.id}" data-cat-id="${e.category}" data-name="${e.name.toLowerCase()}">
            <span class="list-row-lead">${A.figure.thumb(e.id, { size: 44 })}</span>
            <span class="list-row-main"><span class="list-row-title">${e.name}</span><span class="list-row-sub meta"><span class="today-catname cat-${A.cat(e).id}">${A.cat(e).label}</span><span>${e.custom ? 'Your own' : 'Level ' + e.level}</span><span>${fmt.range(e.dosage.range, e.unit, e.perSide)}</span></span></span>
            <span class="list-row-chev">${icon('plus', 18)}</span></button>`)}</div>
          <p class="today-addnone muted" hidden>No exercise matches that. Try another word, or create your own.</p>
          <button type="button" class="btn btn-secondary btn-block" data-create="1">${icon('edit', 18)}Create your own</button>
        </div>`);
        const q = bodyEl.querySelector('[data-f="q"]');
        const filter = () => {
          const term = q.value.trim().toLowerCase();
          let shown = 0;
          bodyEl.querySelectorAll('[data-add]').forEach(b => {
            const ok = (catSel === 'all' || b.getAttribute('data-cat-id') === catSel) && (!term || b.getAttribute('data-name').indexOf(term) >= 0);
            b.hidden = !ok;
            if (ok) shown++;
          });
          bodyEl.querySelector('.today-addnone').hidden = shown > 0;
        };
        q.addEventListener('input', filter);
        bodyEl.addEventListener('click', ev => {
          const t = ev.target;
          const c = t.closest && t.closest('[data-cat]');
          if (c) {
            catSel = c.getAttribute('data-cat');
            bodyEl.querySelectorAll('[data-cat]').forEach(x => x.setAttribute('aria-pressed', x === c ? 'true' : 'false'));
            filter();
            return;
          }
          const a = t.closest && t.closest('[data-add]');
          if (a) { h.close(); addToSession(a.getAttribute('data-add')); return; }
          if (t.closest && t.closest('[data-create]')) { h.close(); createSheet(); }
        });
      },
      actions: [{ label: 'Cancel', kind: 'plain' }]
    });
  }
  function addToSession(id) {
    const s = liveSession();
    if (!s) return;
    const ex = A.exercise(id);
    G().addExercise(s, id, ex || undefined);
    save(s);
    const key = 'x:' + (s.items.length - 1);
    A.refresh();
    A.toast(exName(id) + ' added to this session.');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = root && root.querySelector('[data-card="' + CSS.escape(key) + '"]');
      if (el) { el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
    }));
  }
  function createSheet() {
    const cats = L().CATEGORIES || [];
    const h = A.sheet({
      title: 'Create your own exercise', sub: 'It is added to this session and kept in your library.',
      body: html`<div class="today-sheet today-create">
        <label class="field"><span class="field-label">Name</span><input class="input" type="text" maxlength="60" data-f="name" placeholder="For example: ring support hold" autocomplete="off"></label>
        <label class="field"><span class="field-label">Category</span><span class="select-wrap"><select class="select" data-f="cat">${cats.map(c => html`<option value="${c.id}"${c.id === 'push' ? raw(' selected') : ''}>${c.label}</option>`)}</select></span></label>
        <div class="field"><span class="field-label">Measured in</span><div class="seg" role="radiogroup" aria-label="Measured in"><button type="button" class="seg-btn" role="radio" data-unit="reps" aria-checked="true">Reps</button><button type="button" class="seg-btn" role="radio" data-unit="sec" aria-checked="false">Seconds</button></div></div>
        <label class="switch-row"><span class="grow">Done on each side</span><input type="checkbox" class="switch" data-f="side"></label>
        <p class="today-target-msg" role="alert" hidden></p>
      </div>`,
      actions: [{
        label: 'Create and add', kind: 'primary', onTap(h) {
          const b = h.body;
          const name = String(b.querySelector('[data-f="name"]').value || '').trim().replace(/\s+/g, ' ');
          const msg = b.querySelector('.today-target-msg');
          if (!name) { msg.textContent = 'Give it a name first.'; msg.hidden = false; b.querySelector('[data-f="name"]').focus(); return false; }
          const unitBtn = b.querySelector('[data-unit][aria-checked="true"]');
          const rec = {
            id: S().uid('c'), name, category: b.querySelector('[data-f="cat"]').value || 'other',
            unit: unitBtn && unitBtn.getAttribute('data-unit') === 'sec' ? 'sec' : 'reps', perSide: !!b.querySelector('[data-f="side"]').checked
          };
          S().upsert('custom', rec);
          addToSession(rec.id);
          return true;
        }
      }, { label: 'Cancel', kind: 'plain' }]
    });
    h.body.addEventListener('click', ev => {
      const u = ev.target.closest && ev.target.closest('[data-unit]');
      if (!u) return;
      h.body.querySelectorAll('[data-unit]').forEach(x => x.setAttribute('aria-checked', x === u ? 'true' : 'false'));
    });
  }

  /* ----- finish */
  function finish() {
    flushNote();
    const m = model();
    if (m.future) return;
    const s = m.session;
    if (!s || G().isEmpty(s)) { A.toast('Log a set or tick something first, then finish.'); return; }
    s.finishedAt = Date.now();
    if (num(s.startedAt) && s.startedAt > s.finishedAt) s.startedAt = s.finishedAt;
    save(s);
    A.timer.stopRest();
    A.refresh();
    summarySheet(model(), s);
  }
  function summarySheet(m, s) {
    const sum = summary(m, s), st = sum.st;
    const time = st.durationMin == null ? null : st.durationMin < 1 ? '<1' : String(st.durationMin);
    A.sheet({
      title: 'Session complete', sub: fmt.date(s.date, 'long') + (s.title ? ' \u00b7 ' + s.title : ''),
      body: html`<div class="today-sheet today-summary">
        <div class="stats">
          <div class="stat"><span class="stat-value accent">${st.setsLogged}</span><span class="stat-label">Sets done</span></div>
          ${time != null ? html`<div class="stat"><span class="stat-value">${time}<span class="stat-unit">min</span></span><span class="stat-label">Time taken</span></div>` : ''}
          <div class="stat"><span class="stat-value">${st.itemsDone}<span class="stat-unit">of ${st.itemsTotal}</span></span><span class="stat-label">Exercises</span></div>
        </div>
        ${sum.pbs.length ? html`<div class="today-sum-sec"><div class="card-title">New personal bests</div><ul class="bullets">${sum.pbs.map(p => html`<li><strong>${exName(p.id)}</strong>: ${fmt.value(p.top, p.unit)} <span class="muted">(was ${fmt.value(p.was, p.unit)})</span></li>`)}</ul></div>` : ''}
        ${sum.ups.length ? html`<div class="today-sum-sec"><div class="card-title">Ready to move up</div><ul class="bullets">${sum.ups.map(u => html`<li><strong>${exName(u.id)}</strong> <span class="muted">to</span> ${exName(u.next)}</li>`)}</ul><p class="today-sum-hint">Use Move up on the exercise card to change your plan.</p></div>` : ''}
        ${!sum.pbs.length && !sum.ups.length ? html`<p class="today-sheet-text muted">Rest well. Your next session builds on this one.</p>` : ''}
      </div>`,
      actions: [{ label: 'Done', kind: 'primary' }]
    });
  }

  /* ============================================================== desktop detail pane: the "up next" exercise */
  function upNext(m) {
    if (m.future || m.finished) return null;
    return m.entries.find(r => r.type === 'work' && !r.item.skipped && rowsOf(r.item).some(x => !x.done)) || null;
  }
  function upNextId(m) {
    const r = upNext(m);
    if (!r) return (m.finished ? 'fin|' : 'none|') + m.date;
    return r.key + '|' + r.item.exerciseId + '|' + rowsOf(r.item).findIndex(x => !x.done) + '|' + rowsOf(r.item).length;
  }
  function emptyDetail(el) {
    const m = model();
    const r = upNext(m);
    ui.upNext = upNextId(m);
    A.actions(el, { open(b) { const id = b.getAttribute('data-id'); if (id) A.open('exercise', id); } });
    if (!r) {
      const msg = m.finished ? 'Session complete. Rest well.' : m.isRest ? 'A rest day. ' + ((m.showDay && m.showDay.note) || 'Nothing to log.') : m.future ? 'Tap an exercise to see how to do it.' : m.entries.length ? 'Every set is logged. Finish the session when you are ready.' : 'Nothing to log here yet. Tap an exercise anywhere to see how to do it.';
      el.innerHTML = String(html`<div class="detail-empty-default">${icon(m.finished ? 'check' : 'info', 30)}<p>${msg}</p></div>`);
      return;
    }
    const id = r.item.exerciseId, ex = A.exercise(id);
    const rows = rowsOf(r.item), next = rows.findIndex(x => !x.done);
    const how = r.alt ? '' : (r.plan && r.plan.note) || '';
    el.innerHTML = String(html`<div class="today-pane">
      <div class="today-pane-head"><div class="card-title">Up next \u00b7 set ${next + 1} of ${rows.length}</div>
        <h2 class="today-pane-title">${exName(id)}</h2>
        <p class="today-pane-sub meta">${targetBits(r.item.target, r.plan).map(b => html`<span>${b}</span>`)}</p></div>
      <div class="fig-stage today-pane-fig"></div>
      ${how ? html`<div class="card today-pane-how"><div class="card-title">Your note</div><p>${how}</p></div>` : ''}
      ${ex && ex.cues && ex.cues.length ? html`<div class="today-pane-sec"><div class="card-title">Cues</div><ul class="bullets">${ex.cues.map(c => html`<li>${c}</li>`)}</ul></div>` : ''}
      ${ex ? html`<div><button type="button" class="btn btn-secondary btn-sm" data-action="open" data-id="${id}">${icon('info', 16)}Full guide</button></div>` : ''}
    </div>`);
    A.figure.mount(el.querySelector('.today-pane-fig'), id);
  }

  /* the note is saved 700 ms after typing stops: save the tail too when the app is hidden or closed */
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNote(); });
  window.addEventListener('pagehide', () => flushNote());

  A.registerScreen('today', {
    render,
    /* the date (or the pinned session) may have changed while Today was hidden: show the right day */
    onShow() { if (ui.shown !== shownKey()) A.refresh('screen'); },
    onHide() { flushNote(); },
    emptyDetail
  });
  window.CaliToday = { model };
})();
