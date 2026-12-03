/*
 * js/screens/skills.js  ->  window.CaliSkills        The Skills tab and the 'path' detail view.
 * This is where the user says "I want to learn this" and is told where to start and how much to do.
 * Styles: css/skills.css (every selector is scoped under .skills-screen or .skills-view; component classes come from styles.css).
 * Classic script, one IIFE. Needs CaliApp (js/app.js), CaliLib, CaliLogic, CaliStore (reached through CaliApp).
 *
 * WHAT IT SHOWS
 *   Skills tab (registerScreen 'skills')
 *     "Your skills"  the paths with an entry in settings.pathLevels, as rich cards: thumbnail of the current step, name,
 *                    "Step 2 of 5: Tuck L-sit", a bar across the ladder (finished steps plus the share of the current step's
 *                    goal already reached), the user's best and the current standard.
 *     "Your goals"   only while nothing is started: the handstand push-up (hspu) and the planche, each with a
 *                    "Find my starting step" button that opens the placement check straight from the list.
 *     "Explore"      every path that is not started: thumbnail of the final move, name, tagline, difficulty pips (from the
 *                    levels of the steps) and equipment chips. The two goal paths come first.
 *     emptyDetail    desktop pane invitation with the two goal paths as buttons.
 *   Path view (registerView 'path'; open it with CaliApp.open('path', pathId), route #/skills/path/<id>)
 *     hero (name, tagline, animated figure of the last step, "The goal"), summary, "What to expect", equipment,
 *     "Before you start" (prerequisites; a prerequisite that names an exercise opens it and shows the user's best; it counts
 *     as met when the best reaches the first number in its text), "Where do I start?", the ladder, "How to train it",
 *     "Support work", "Stay safe".
 *
 * DATA IT READS AND WRITES
 *   Reads fresh on every render: CaliStore.data.settings, CaliStore.sessions(), CaliStore.data.plans, CaliApp.exercise(id).
 *   Writes settings.pathLevels[pathId] = step index (0-based) and calls CaliStore.save('settings') at once.
 *     A saved level equal to the number of steps means "finished the whole ladder"; anything above is treated the same, a
 *     negative or non-numeric entry as "not started". The step picker never writes a value outside 0 .. steps - 1.
 *   "Add to my plan..." edits the ACTIVE programme with CaliLogic.addItem (sets = the step's lower set count, range = the
 *     step's range, tag = CaliLogic.slotTag of the exercise), then sets rest, restSec and rir of the new item from the step's dosage,
 *     saves 'plans' and offers Undo. Undo removes the slots this add put in and nothing else (the whole earlier plan is
 *     never copied back: a change from the other device may have arrived in between).
 *   After every change it calls CaliApp.refresh() so the other tabs and the open path page pick the change up.
 *
 * PLACEMENT CHECK  (a sheet; questions one at a time, Yes / No / Not sure, Not sure counts as No, stops at the first No,
 *   progress bar, Back goes one question back). Result = CaliLogic.placement(path, answers). An empty question list goes
 *   straight to the result (step 1).
 *
 * PUBLIC: window.CaliSkills = {
 *   openPlacement(pathId)          open the placement sheet for a path
 *   openAddToPlan(pathId, stepIdx) open the add-to-plan sheet for a step
 *   dosageWords(path, stepIdx)     the step's dosage as a plain sentence: '3 to 5 sets of 10 to 20 seconds, 60 to 90 seconds
 *                                  rest, stop with about 2 to 3 left in the tank, 2 to 3 times a week'
 *   progress(path)                 { level, n, cur, started, complete, frac, pct, best, goal, reached } for one path
 * }
 * Markup hooks other code (and the checks in tools) may rely on: [data-action="find"] (open placement), [data-action="path"]
 * (open a path, data-id), [data-action="plan"] (add to plan, data-id, data-step), [data-action="next"], [data-action="change"],
 * [data-action="retake"], .skills-step (ladder step; .is-done .is-current .is-upcoming), .skills-card.
 */
(function () {
  'use strict';
  const A = window.CaliApp;
  const { html, raw, fmt, icon } = A;

  const GOALS = ['hspu', 'planche'];
  const LEVELS = ['', 'Beginner', 'Novice', 'Intermediate', 'Advanced', 'Elite'];
  const EQUIP = {
    bar: 'Pull-up bar', chairs: 'Two sturdy chairs', wall: 'Wall', box: 'Box or chair', table: 'Table', parallettes: 'Parallettes',
    band: 'Resistance band', doorframe: 'Doorframe', rings: 'Rings'
  };
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  let pendingFocus = null; /* selector to focus after the next render of the path view */

  /* ------------------------------------------------------------------ small helpers */
  const isNum = v => typeof v === 'number' && isFinite(v);
  const arr = v => (Array.isArray(v) ? v : []);
  const paths = () => arr(A.lib.PATHS);
  const settings = () => A.store.data.settings || {};
  const exOf = id => A.exercise(id);
  const stepName = step => { const e = step && exOf(step.exerciseId); return e ? e.name : (step ? String(step.exerciseId) : ''); };
  const plural = (n, one, many) => (n === 1 ? one : many);

  function levelOf(path) {
    const pl = settings().pathLevels;
    const v = pl && path ? pl[path.id] : undefined;
    return isNum(v) && v >= 0 ? Math.floor(v) : null;
  }

  /* One summary per path: where the user is and how far along the current step. */
  function progress(path) {
    const steps = arr(path && path.steps);
    const n = steps.length;
    const lv = levelOf(path);
    const out = { level: lv, n, cur: 0, started: lv !== null, complete: false, frac: 0, pct: 0, best: null, goal: null, reached: false };
    if (!n) return out;
    const status = A.logic.pathStatus(path, A.store.sessions(), settings());
    out.complete = lv !== null && lv >= n;
    out.cur = Math.min(lv === null ? 0 : lv, n - 1);
    const st = status.steps[out.cur] || {};
    out.best = st.best == null ? null : st.best;
    out.goal = st.goal == null ? null : st.goal;
    out.reached = !!st.reached;
    out.frac = out.goal ? Math.max(0, Math.min(1, (out.best || 0) / out.goal)) : 0;
    out.pct = lv === null ? 0 : out.complete ? 1 : (out.cur + out.frac) / n;
    return out;
  }

  function levelRange(path) {
    const ls = arr(path && path.steps).map(s => { const e = exOf(s.exerciseId); return e && isNum(e.level) ? e.level : null; }).filter(v => v !== null);
    if (!ls.length) return null;
    return { min: Math.min.apply(null, ls), max: Math.max.apply(null, ls) };
  }

  function difficulty(path) {
    const r = levelRange(path);
    if (!r) return '';
    const label = r.min === r.max ? LEVELS[r.max] : LEVELS[r.min] + ' to ' + LEVELS[r.max];
    const pips = [1, 2, 3, 4, 5].map(i => html`<span class="skills-pip${i > r.max ? '' : i < r.min ? ' is-base' : ' is-on'}"></span>`);
    return html`<span class="skills-diff" role="img" aria-label="${'Difficulty: ' + label}"><span class="skills-pips" aria-hidden="true">${pips}</span><span class="skills-diff-text" aria-hidden="true">${label}</span></span>`;
  }

  function equipChips(path) {
    const eq = arr(path && path.equipment);
    if (!eq.length) return html`<span class="skills-eq">No equipment</span>`;
    return eq.map(k => html`<span class="skills-eq">${EQUIP[k] || k}</span>`);
  }

  /* ------------------------------------------------------------------ plain-words dosage */
  function toWords(r, one, many) {
    const a = Array.isArray(r) ? r[0] : r;
    const b = Array.isArray(r) && r.length > 1 ? r[1] : a;
    if (!isNum(a)) return '';
    if (!isNum(b) || a === b) return a + ' ' + plural(a, one, many);
    return a + ' to ' + b + ' ' + many;
  }
  function secWord(v) { return v >= 120 && v % 60 === 0 ? (v / 60) + ' ' + plural(v / 60, 'minute', 'minutes') : v + ' ' + plural(v, 'second', 'seconds'); }
  function restWords(r) {
    const a = Array.isArray(r) ? r[0] : r;
    const b = Array.isArray(r) && r.length > 1 ? r[1] : a;
    if (!isNum(a) || (a === 0 && (!isNum(b) || b === 0))) return '';
    if (!isNum(b) || a === b) return secWord(a) + ' rest';
    const sa = secWord(a), sb = secWord(b);
    const ua = sa.split(' ')[1], ub = sb.split(' ')[1];
    return (ua === ub ? sa.split(' ')[0] : sa) + ' to ' + sb + ' rest';
  }
  function timesWords(r) {
    const a = Array.isArray(r) ? r[0] : r;
    const b = Array.isArray(r) && r.length > 1 ? r[1] : a;
    if (!isNum(a)) return '';
    if (!isNum(b) || a === b) return a === 1 ? 'once a week' : a + ' times a week';
    return a + ' to ' + b + ' times a week';
  }
  function rangeWords(r, ex) {
    const unit = ex && ex.unit === 'sec' ? 'sec' : 'reps';
    const w = unit === 'sec' ? toWords(r, 'second', 'seconds') : toWords(r, 'rep', 'reps');
    return w + (ex && ex.perSide ? ' on each side' : '');
  }
  function dosageWords(path, idx) {
    const step = arr(path && path.steps)[idx];
    if (!step) return '';
    const d = step.dosage || {};
    const ex = exOf(step.exerciseId);
    const bits = [];
    const sets = toWords(d.sets, 'set', 'sets');
    const rng = rangeWords(d.range, ex);
    if (sets && rng) bits.push(sets + ' of ' + rng);
    else if (sets) bits.push(sets);
    const rest = restWords(d.restSec);
    if (rest) bits.push(rest);
    if (Array.isArray(d.rir) && isNum(d.rir[0])) {
      const a = d.rir[0], b = isNum(d.rir[1]) ? d.rir[1] : a;
      bits.push('stop with about ' + (a === b ? a : a + ' to ' + b) + ' left in the tank');
    }
    const freq = timesWords(path.frequency && path.frequency.perWeek);
    if (freq) bits.push(freq);
    return bits.join(', ');
  }
  /* the same dosage as a short meta line: 3-5 sets, 10-20 s, 60-90 s rest, RIR 2-3 */
  function dosageMeta(step) {
    const d = (step && step.dosage) || {};
    const ex = exOf(step && step.exerciseId);
    const out = [];
    if (d.sets) out.push(fmt.sets(d.sets) + ' ' + plural(Array.isArray(d.sets) ? d.sets[1] : d.sets, 'set', 'sets'));
    if (d.range) out.push(fmt.range(d.range, ex ? ex.unit : 'reps', ex && ex.perSide));
    const rs = Array.isArray(d.restSec) ? d.restSec : null;
    if (rs && isNum(rs[0]) && rs[0] + (rs[1] || 0) > 0) out.push(fmt.sets(rs) + ' s rest');
    if (Array.isArray(d.rir)) out.push('RIR ' + fmt.rir(d.rir));
    return out;
  }

  /* ------------------------------------------------------------------ writing the level */
  function setLevel(path, idx) {
    const st = A.store.data.settings;
    if (!st.pathLevels || typeof st.pathLevels !== 'object') st.pathLevels = {};
    st.pathLevels[path.id] = Math.max(0, Math.min(arrLen(path.steps), Math.floor(idx)));
    A.store.save('settings');
    pendingFocus = '.skills-start-title';
    A.refresh();
  }
  function arrLen(a) { return arr(a).length; }

  /* ------------------------------------------------------------------ placement sheet */
  function openPlacement(pathId) {
    const path = A.lib.path(pathId);
    if (!path || !arrLen(path.steps)) return;
    const qs = arr(path.placement);
    const state = { i: 0, answers: [], done: qs.length === 0 };

    A.sheet({
      title: 'Find my starting step',
      sub: path.name,
      body(bodyEl, handle) {
        const root = document.createElement('div');
        root.className = 'skills-place';
        bodyEl.appendChild(root);

        function draw(focus) {
          if (!state.done) {
            const q = qs[state.i];
            const pct = Math.round(((state.i + 1) / qs.length) * 100);
            root.innerHTML = String(html`
              <div class="skills-place-prog"><span class="skills-place-count">Question ${state.i + 1} of ${qs.length}</span>
                <div class="bar bar-sm" role="progressbar" aria-label="Progress" aria-valuemin="1" aria-valuemax="${qs.length}" aria-valuenow="${state.i + 1}"><div class="bar-fill" style="${'--p:' + pct + '%'}"></div></div></div>
              <h3 class="skills-place-q" tabindex="-1">${q.q}</h3>
              <div class="skills-place-btns">
                <button type="button" class="btn btn-primary btn-lg btn-block" data-action="ans" data-v="yes">Yes</button>
                <button type="button" class="btn btn-secondary btn-lg btn-block" data-action="ans" data-v="no">No</button>
                <button type="button" class="btn btn-secondary btn-block" data-action="ans" data-v="unsure">Not sure</button>
              </div>
              <p class="card-sub">Answer for what you can do today with good form. Not sure counts as no, so you start a little easier and move up fast.</p>
              ${state.i > 0 ? html`<button type="button" class="btn btn-plain btn-sm skills-place-back" data-action="back">${icon('back', 16)}Previous question</button>` : ''}`);
          } else {
            const idx = A.logic.placement(path, state.answers);
            const step = path.steps[idx];
            const ex = exOf(step.exerciseId);
            const stopAt = state.answers.findIndex(a => a !== true);
            let why;
            if (!qs.length) why = 'This skill has no check questions, so it starts at the first step.';
            else if (stopAt >= 0) why = html`You stopped at: <em>${qs[stopAt].q}</em>`;
            else why = 'You said yes to every question, so you start at the last step.';
            root.innerHTML = String(html`
              <div class="skills-result">
                <div class="skills-result-top">${A.figure.thumb(step.exerciseId, { size: 72 })}
                  <div class="skills-result-main"><span class="badge badge-accent">Step ${idx + 1} of ${path.steps.length}</span>
                    <h3 class="skills-place-q" tabindex="-1">Start here: ${ex ? ex.name : step.exerciseId}</h3></div></div>
                <p class="skills-why">${why}</p>
                <div class="kv skills-result-kv">
                  <div class="kv-row"><span class="kv-key">Move on when</span><span class="kv-val">${step.standard}</span></div>
                  <div class="kv-row"><span class="kv-key">How much</span><span class="kv-val">${dosageWords(path, idx)}</span></div>
                </div>
                <div class="skills-place-btns">
                  <button type="button" class="btn btn-primary btn-lg btn-block" data-action="set">Set as my step</button>
                  <button type="button" class="btn btn-secondary btn-block" data-action="plan">Add to my plan...</button>
                </div>
                ${qs.length ? html`<button type="button" class="btn btn-plain btn-sm skills-place-back" data-action="back">${icon('back', 16)}Change my last answer</button>` : ''}
              </div>`);
          }
          if (focus !== false) {
            const h = root.querySelector('.skills-place-q');
            if (h) { try { h.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
          }
          bodyEl.scrollTop = 0;
        }

        A.actions(root, {
          ans(b) {
            const v = b.getAttribute('data-v');
            state.answers[state.i] = v === 'yes';
            state.answers.length = state.i + 1;
            if (v !== 'yes' || state.i >= qs.length - 1) state.done = true; else state.i += 1;
            draw();
          },
          back() {
            if (state.done) { state.done = false; state.i = Math.max(0, Math.min(qs.length - 1, state.answers.length - 1)); state.answers.length = state.i; }
            else if (state.i > 0) { state.i -= 1; state.answers.length = state.i; }
            draw();
          },
          set() {
            const idx = A.logic.placement(path, state.answers);
            setLevel(path, idx);
            handle.close();
            A.toast('Your step on ' + path.name + ': ' + stepName(path.steps[idx]) + '.', { action: { label: 'Open', onTap() { A.open('path', path.id); } } });
          },
          /* adding the placed step to the plan also makes it "my step"; the check closes once it is added */
          plan() {
            openAddToPlan(path.id, A.logic.placement(path, state.answers), {
              place: true,
              onAdded() { setTimeout(() => handle.close(), 0); }
            });
          }
        });
        draw(false);
        const h0 = root.querySelector('.skills-place-q');
        if (h0) { try { h0.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
      }
    });
  }

  /* ------------------------------------------------------------------ add to plan sheet */
  function candidateDays(prog) {
    const days = arr(prog && prog.days);
    let c = days.filter(d => d.type === 'skill' || d.type === 'strength');
    if (!c.length) c = days.filter(d => arrLen(d.items) > 0);
    return c;
  }
  function dayLabel(prog, day) {
    if (prog.schedule === 'weekly' && isNum(day.dow)) return DAY_NAMES[day.dow];
    return 'Every session';
  }

  /* opts.place (from the placement result): a successful add also sets this step as the user's level on the path,
     and Undo puts the old level back; opts.onAdded() runs after a successful add. */
  function openAddToPlan(pathId, idx, opts) {
    opts = opts || {};
    const path = A.lib.path(pathId);
    const step = path && arr(path.steps)[idx];
    if (!step) return;
    const plans = A.store.data.plans;
    const prog = A.logic.programme(plans);
    const ex = exOf(step.exerciseId);
    const name = ex ? ex.name : step.exerciseId;
    if (!prog || !ex) { A.toast('The plan could not be found. Open Settings to check your programme.', { error: true }); return; }
    const d = step.dosage || {};
    const sets = isNum(d.sets && d.sets[0]) ? d.sets[0] : (isNum(d.sets) ? d.sets : 3);
    const range = Array.isArray(d.range) ? [d.range[0], d.range[1] == null ? d.range[0] : d.range[1]] : null;
    const days = candidateDays(prog);
    const has = day => arr(day.items).some(it => it && it.exerciseId === step.exerciseId);
    const free = days.filter(day => !has(day));
    let pre = free.filter(day => day.type === 'skill');
    if (!pre.length && free.length) pre = [free[0]];
    const preIds = pre.map(day => day.id);
    const useWords = toWords([sets, sets], 'set', 'sets') + (range ? ' of ' + rangeWords(range, ex) : '') + (restWords(d.restSec) ? ', ' + restWords(d.restSec) : '');
    const lead = days.length > 1 || prog.schedule === 'weekly'
      ? html`<strong>${name}</strong> goes into each day you tick, before the cool-down, as <strong>${useWords}</strong>. You can change it later in your plan.`
      : html`<strong>${name}</strong> goes into your session before the cool-down, as <strong>${useWords}</strong>. You can change it later in your plan.`;
    const acts = free.length
      ? [{ label: 'Add to plan', kind: 'primary', onTap(h) { return commit(h); } }, { label: 'Cancel', kind: 'plain' }]
      : [{ label: 'Close', kind: 'plain' }];

    function commit(h) {
      const ids = Array.from(h.body.querySelectorAll('input[data-day]:checked')).map(i => i.getAttribute('data-day'));
      if (!ids.length) { A.toast('Tick at least one day.', { error: true }); return false; }
      const live = A.store.data.plans;
      const lp = A.logic.programme(live);
      if (!lp) return false;
      const added = [], names = [];
      ids.forEach(id => {
        const day = arr(lp.days).find(x => x.id === id);
        if (!day || has(day)) return;
        const item = A.logic.addItem(live, lp.id, day.id, step.exerciseId, { sets, range: range || undefined, tag: A.logic.slotTag(step.exerciseId) });
        if (!item) return;
        const patch = {};
        if (Array.isArray(d.rir)) patch.rir = d.rir.slice();
        if (Array.isArray(d.restSec) && isNum(d.restSec[0])) {
          const a = d.restSec[0], b = isNum(d.restSec[1]) ? d.restSec[1] : a;
          patch.restSec = Math.round((a + b) / 2);
          patch.rest = a === b ? a + 's' : a + '–' + b + 's';
        }
        A.logic.updateItem(live, item.slot, patch);
        added.push(item.slot);
        names.push(lp.schedule === 'weekly' && isNum(day.dow) ? DAY_NAMES[day.dow] : 'your session');
      });
      if (!added.length) { A.toast('Nothing was added.', { error: true }); return false; }
      A.store.save('plans');
      const lv = A.store.data.settings && A.store.data.settings.pathLevels;
      const hadLevel = !!(lv && typeof lv === 'object' && Object.prototype.hasOwnProperty.call(lv, path.id));
      const oldLevel = hadLevel ? lv[path.id] : null;
      if (opts.place) setLevel(path, idx); else A.refresh();
      const where = names.length > 2 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names.join(' and ');
      A.toast('Added ' + name + ' to ' + where + (opts.place ? '. It is now your step on ' + path.name + '.' : '.'), {
        action: {
          label: 'Undo',
          onTap() {
            // only what this add put in comes out again; whatever else changed in the plan since then stays
            added.forEach(sl => A.logic.removeItem(A.store.data.plans, sl));
            A.store.save('plans');
            if (opts.place) {
              const st = A.store.data.settings;
              if (st.pathLevels && typeof st.pathLevels === 'object') {
                if (hadLevel) st.pathLevels[path.id] = oldLevel; else delete st.pathLevels[path.id];
                A.store.save('settings');
              }
            }
            A.refresh();
          }
        }
      });
      if (typeof opts.onAdded === 'function') opts.onAdded();
      return true;
    }

    A.sheet({
      title: 'Add to my plan',
      sub: prog.name + ' is your active programme',
      actions: acts,
      body: html`<p class="skills-add-lead">${lead}</p>
        ${free.length ? '' : html`<div class="banner banner-info">${icon('info', 20)}<div class="banner-text">${name} is already in every day you could add it to.</div></div>`}
        <div class="skills-days" role="group" aria-label="Days to add it to">
          ${days.map(day => {
            const inDay = has(day);
            return html`<label class="check-row skills-day${inDay ? ' is-off' : ''}">
              <input type="checkbox" class="tick" data-day="${day.id}"${inDay ? raw(' disabled') : preIds.indexOf(day.id) >= 0 ? raw(' checked') : ''}>
              <span class="check-row-text"><span class="skills-day-name">${dayLabel(prog, day)}</span><span class="skills-day-sub">${inDay ? 'Already in this day, so it is skipped.' : day.title}</span></span></label>`;
          })}
        </div>
        ${prog.schedule === 'weekly' ? html`<p class="card-sub skills-add-note">Using the gym week instead? Switch programme in Settings first.</p>` : ''}`
    });
  }

  /* ------------------------------------------------------------------ Skills tab */
  function skillCard(path) {
    const pr = progress(path);
    const step = path.steps[pr.cur];
    const ex = step && exOf(step.exerciseId);
    const stepLine = pr.complete ? 'Finished all ' + pr.n + ' steps' : 'Step ' + (pr.cur + 1) + ' of ' + pr.n + ': ' + stepName(step);
    const unit = ex ? ex.unit : 'reps';
    const foot = pr.complete ? 'Every step done' : pr.best == null ? 'No sets logged for this step yet' : 'Your best ' + fmt.value(pr.best, unit) + (pr.goal ? ' of ' + fmt.value(pr.goal, unit) : '');
    const pct = Math.round(pr.pct * 100);
    return html`<button type="button" class="card card-tap skills-card" data-action="path" data-id="${path.id}">
      <span class="skills-card-top">${A.figure.thumb(step ? step.exerciseId : '', { size: 64 })}
        <span class="skills-card-main"><span class="skills-card-name">${path.name}</span><span class="skills-card-step">${stepLine}</span></span>
        <span class="skills-chev">${icon('chevron', 18)}</span></span>
      <span class="skills-card-bar"><span class="bar" aria-hidden="true"><span class="bar-fill" style="${'--p:' + pct + '%'}"></span></span>
        <span class="skills-card-foot"><span>${foot}</span><span class="tnum">${pct}% of the ladder</span></span></span>
      ${step && !pr.complete ? html`<span class="skills-card-std"><strong>Move on when:</strong> ${step.standard}</span>` : ''}
    </button>`;
  }

  function goalCard(path) {
    const last = path.steps[path.steps.length - 1];
    return html`<div class="card skills-goal">
      <button type="button" class="skills-goal-main" data-action="path" data-id="${path.id}">
        ${A.figure.thumb(last ? last.exerciseId : '', { size: 64 })}
        <span class="skills-card-main"><span class="skills-card-name">${path.name}</span><span class="skills-card-step">${path.tagline}</span></span>
        <span class="skills-chev">${icon('chevron', 18)}</span></button>
      <button type="button" class="btn btn-primary btn-block" data-action="find" data-id="${path.id}">Find my starting step</button>
    </div>`;
  }

  function exploreCard(path) {
    const last = path.steps[path.steps.length - 1];
    return html`<button type="button" class="card card-tap skills-explore" data-action="path" data-id="${path.id}">
      <span class="skills-card-top">${A.figure.thumb(last ? last.exerciseId : '', { size: 56 })}
        <span class="skills-card-main"><span class="skills-card-name">${path.name}</span><span class="skills-card-tag">${path.tagline}</span></span>
        <span class="skills-chev">${icon('chevron', 18)}</span></span>
      <span class="skills-explore-foot">${difficulty(path)}<span class="skills-eqs">${equipChips(path)}</span></span>
    </button>`;
  }

  function renderList(el) {
    const all = paths();
    const started = all.filter(p => levelOf(p) !== null);
    const goals = all.filter(p => GOALS.indexOf(p.id) >= 0).sort((a, b) => GOALS.indexOf(a.id) - GOALS.indexOf(b.id));
    const showGoals = !started.length && goals.length > 0;
    const rest = all.filter(p => levelOf(p) === null && !(showGoals && GOALS.indexOf(p.id) >= 0));
    rest.sort((a, b) => (GOALS.indexOf(a.id) < 0 ? 9 : GOALS.indexOf(a.id)) - (GOALS.indexOf(b.id) < 0 ? 9 : GOALS.indexOf(b.id)));
    el.innerHTML = String(html`<div class="skills-screen">
      ${A.header('Skills', 'Pick a move. See where to start and how much to do.')}
      ${started.length ? html`<h2 class="section-title">Your skills <span class="section-title-aside">${started.length}</span></h2>
        <div class="skills-cards">${started.map(skillCard)}</div>` : ''}
      ${showGoals ? html`<h2 class="section-title">Your goals</h2>
        <p class="skills-lead">Not sure where to begin? Answer a few questions about what you can do today and you get a first step, with how much to do.</p>
        <div class="skills-cards">${goals.map(goalCard)}</div>` : ''}
      ${rest.length ? html`<h2 class="section-title">Explore <span class="section-title-aside">${rest.length}</span></h2>
        <div class="skills-cards skills-cards-grid">${rest.map(exploreCard)}</div>` : ''}
      ${!all.length ? html`<div class="empty"><span class="empty-icon">${icon('skills', 28)}</span><p class="empty-title">No skills yet</p><p class="empty-text">The skill list could not be loaded. Reload the page to try again.</p></div>` : ''}
    </div>`);
    A.actions(el, {
      path(b) { A.open('path', b.getAttribute('data-id')); },
      find(b) { openPlacement(b.getAttribute('data-id')); }
    });
  }

  function renderEmptyDetail(el) {
    const goals = GOALS.map(id => A.lib.path(id)).filter(Boolean);
    el.innerHTML = String(html`<div class="skills-view skills-invite">
      <span class="skills-invite-icon">${icon('skills', 30)}</span>
      <h2 class="skills-invite-title">Pick a skill</h2>
      <p class="skills-invite-text">Choose a move on the left to see where to start, how much to do and the steps between here and there.</p>
      ${goals.length ? html`<div class="skills-invite-btns">${goals.map(p => html`<button type="button" class="btn btn-secondary btn-block" data-action="path" data-id="${p.id}">${p.name}</button>`)}</div>` : ''}
    </div>`);
    A.actions(el, { path(b) { A.open('path', b.getAttribute('data-id')); } });
  }

  /* ------------------------------------------------------------------ path view */
  function prereqRows(path, sessions) {
    const rows = arr(path.prerequisites);
    if (!rows.length) return '';
    return html`<ul class="skills-checklist">${rows.map(q => {
      const ex = q.exerciseId ? exOf(q.exerciseId) : null;
      const bestRec = ex ? A.logic.best(sessions, ex.id) : null;
      const m = /(\d+)/.exec(q.text || '');
      let need = m ? Number(m[1]) : null;
      if (need !== null && /minute/i.test(q.text)) need *= 60;
      const met = !!(ex && bestRec && need !== null && bestRec.value >= need);
      const sub = !ex ? '' : bestRec ? 'Your best: ' + fmt.value(bestRec.value, ex.unit) + (met ? '. You have this.' : '. Keep going.') : 'Not logged yet. Tap to see how it is done.';
      const inner = html`<span class="skills-tickmark${met ? ' is-met' : ''}">${met ? icon('check', 14) : ''}</span>
        <span class="skills-pre-main"><span class="skills-pre-text">${q.text}<span class="sr-only">${met ? ' (you have this)' : ' (not confirmed yet)'}</span></span>${sub ? html`<span class="skills-pre-sub">${sub}</span>` : ''}</span>
        ${ex ? html`<span class="skills-chev">${icon('chevron', 18)}</span>` : ''}`;
      return ex
        ? html`<li><button type="button" class="skills-pre" data-action="ex" data-id="${ex.id}">${inner}</button></li>`
        : html`<li><div class="skills-pre">${inner}</div></li>`;
    })}</ul>`;
  }

  function startCard(path, pr) {
    const steps = path.steps;
    if (!pr.started) {
      return html`<div class="card card-accent skills-start stack">
        <h3 class="card-heading skills-start-title" tabindex="-1">Where do I start?</h3>
        <p>Answer ${arrLen(path.placement) ? arrLen(path.placement) + ' quick ' + plural(arrLen(path.placement), 'question', 'questions') : 'a quick check'} about what you can do today. You get a first step and how much of it to do. You can change it at any time.</p>
        <button type="button" class="btn btn-primary btn-lg btn-block" data-action="find" data-id="${path.id}">Find my starting step</button>
        <button type="button" class="btn btn-plain btn-sm" data-action="change" data-id="${path.id}">Or choose a step myself</button>
      </div>`;
    }
    const step = steps[pr.cur];
    return html`<div class="card skills-start stack">
      <h3 class="card-heading skills-start-title" tabindex="-1">${pr.complete ? 'You have finished every step' : 'You are on step ' + (pr.cur + 1) + ' of ' + pr.n + ': ' + stepName(step)}</h3>
      <div class="skills-start-row">${A.figure.thumb(step ? step.exerciseId : '', { size: 56 })}
        <p class="card-sub">${pr.complete ? 'That is the whole ladder for ' + path.name + '. Keep the last step in your week to hold on to it, or move back to an earlier step.' : 'Your next target is below, in the ladder. Retake the check if your strength has changed a lot.'}</p></div>
      <div class="btn-row"><button type="button" class="btn btn-secondary" data-action="retake" data-id="${path.id}">Retake the check</button>
        <button type="button" class="btn btn-secondary" data-action="change" data-id="${path.id}">Change step</button></div>
    </div>`;
  }

  function ladder(path, pr, status) {
    const steps = arr(path.steps);
    if (!steps.length) return html`<p class="muted">No steps are listed for this skill yet.</p>`;
    return html`<div class="timeline skills-ladder">${steps.map((s, i) => {
      const ex = exOf(s.exerciseId);
      const unit = ex ? ex.unit : 'reps';
      const done = pr.started && i < Math.min(pr.level, pr.n);
      const cur = pr.started && !pr.complete && i === pr.cur;
      const st = (status.steps[i]) || {};
      const cls = done ? 'is-done' : cur ? 'is-current' : 'is-upcoming';
      const last = i === steps.length - 1;
      const isLastCur = cur && last;
      return html`<div class="timeline-item skills-step ${cls}">
        <span class="timeline-dot">${done ? icon('check', 14) : i + 1}</span>
        <div class="timeline-main skills-step-card">
          <button type="button" class="skills-step-head" data-action="ex" data-id="${s.exerciseId}">
            ${A.figure.thumb(s.exerciseId, { size: 52 })}
            <span class="skills-step-title"><span class="skills-step-name">${ex ? ex.name : s.exerciseId}</span>
              <span class="skills-step-state">${done ? 'Done' : cur ? 'You are here' : last ? 'The goal' : 'Step ' + (i + 1)}</span></span>
            <span class="skills-chev">${icon('chevron', 18)}</span></button>
          <p class="skills-std"><strong>Move on when:</strong> ${s.standard}</p>
          <p class="skills-dose meta">${dosageMeta(s).map(t => html`<span>${t}</span>`)}</p>
          ${s.tip ? html`<p class="skills-tip">${s.tip}</p>` : ''}
          ${st.best != null && !cur ? html`<p class="skills-best">Your best: ${fmt.value(st.best, unit)}${st.goal ? ' (goal ' + fmt.value(st.goal, unit) + ')' : ''}</p>` : ''}
          ${cur ? html`<div class="skills-now">
              ${pr.best == null ? html`<p class="skills-best">No sets logged for this step yet. Log it on the Today tab and your best shows here.</p>`
                : html`<p class="skills-best">Your best: <strong>${fmt.value(pr.best, unit)}</strong>${pr.goal ? ' of ' + fmt.value(pr.goal, unit) : ''}</p>`}
              ${pr.goal ? html`<div class="bar bar-sm" role="progressbar" aria-label="Progress to this step's goal" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pr.frac * 100)}"><div class="bar-fill" style="${'--p:' + Math.round(pr.frac * 100) + '%'}"></div></div>` : ''}
              ${pr.reached ? html`<div class="banner banner-success">${icon('check', 20)}<div class="banner-text">You have hit the goal for this step. If your last sets looked good, you can move on.</div></div>` : ''}
              <div class="skills-step-actions">
                <button type="button" class="btn ${pr.reached ? 'btn-primary' : 'btn-secondary'} btn-block" data-action="next" data-id="${path.id}">${isLastCur ? 'I have reached the goal' : 'I have reached the standard: next step'}</button>
                <button type="button" class="btn btn-secondary btn-block" data-action="plan" data-id="${path.id}" data-step="${i}">Add to my plan...</button>
              </div></div>` : ''}
        </div></div>`;
    })}</div>`;
  }

  function renderPath(el, id) {
    const path = A.lib.path(id);
    if (!path) { el.innerHTML = String(html`<div class="empty"><p class="empty-title">Skill not found</p><p class="empty-text">That skill is not in the list. Go back to Skills and pick another.</p></div>`); return; }
    const steps = arr(path.steps);
    const sessions = A.store.sessions();
    const status = A.logic.pathStatus(path, sessions, settings());
    const pr = progress(path);
    const goalStep = steps[steps.length - 1];
    const goalEx = goalStep && exOf(goalStep.exerciseId);
    const freq = path.frequency || {};
    const freqLine = timesWords(freq.perWeek);
    const restLine = isNum(freq.restDays) ? (freq.restDays === 0 ? 'Days back to back are fine.' : 'Leave ' + freq.restDays + ' rest ' + plural(freq.restDays, 'day', 'days') + ' between sessions.') : '';
    const support = arr(path.support).map(sid => exOf(sid)).filter(Boolean);

    el.innerHTML = String(html`<div class="skills-view">
      <section class="skills-hero">
        <div class="skills-hero-text">
          <h2 class="skills-hero-name">${path.name}</h2>
          <p class="skills-hero-tag">${path.tagline}</p>
          ${pr.started ? html`<span class="badge badge-accent">${pr.complete ? 'All steps done' : 'Step ' + (pr.cur + 1) + ' of ' + pr.n}</span>` : ''}
        </div>
        ${goalStep ? html`<div class="skills-hero-fig"><div class="fig-stage" data-fig="${goalStep.exerciseId}"></div>
          <p class="skills-cap"><span class="badge badge-blue">The goal</span><button type="button" class="skills-cap-link" data-action="ex" data-id="${goalStep.exerciseId}">${goalEx ? goalEx.name : goalStep.exerciseId}</button></p></div>` : ''}
      </section>

      <div class="card stack">
        <p>${path.summary}</p>
        <div class="banner banner-info">${icon('calendar', 20)}<div class="banner-text"><strong>What to expect.</strong> ${path.timeline}</div></div>
        <div class="skills-eq-row"><span class="card-title">Equipment</span><span class="skills-eqs">${equipChips(path)}</span></div>
      </div>

      ${arrLen(path.prerequisites) ? html`<h2 class="section-title">Before you start</h2>
        <div class="card card-flush">${prereqRows(path, sessions)}</div>` : ''}

      <h2 class="section-title">Where do I start?</h2>
      ${startCard(path, pr)}

      <h2 class="section-title">The ladder <span class="section-title-aside">${steps.length} ${plural(steps.length, 'step', 'steps')}, easiest first</span></h2>
      <div class="skills-ladder-wrap">${ladder(path, pr, status)}</div>

      <h2 class="section-title">How to train it</h2>
      <div class="card stack">
        <ul class="bullets">${arr(path.howToTrain).map(t => html`<li>${t}</li>`)}</ul>
        ${freqLine ? html`<div class="kv"><div class="kv-row"><span class="kv-key">How often</span><span class="kv-val">${freqLine}</span></div>${restLine ? html`<div class="kv-row"><span class="kv-key">Rest between sessions</span><span class="kv-val">${restLine}</span></div>` : ''}</div>` : ''}
        <p class="card-sub">Left in the tank is also called RIR, reps in reserve: how many more clean reps or seconds you could still do when you stop the set.</p>
      </div>

      ${support.length ? html`<h2 class="section-title">Support work</h2>
        <p class="skills-lead">Keep these in your week alongside the steps. They build the strength the steps lean on.</p>
        <div class="list">${support.map(e => {
          const dd = e.dosage || {};
          return html`<button type="button" class="list-row" data-action="ex" data-id="${e.id}"><span class="list-row-lead">${A.figure.thumb(e.id, { size: 48 })}</span>
            <span class="list-row-main"><span class="list-row-title">${e.name}</span><span class="list-row-sub meta">${dd.sets ? html`<span>${fmt.sets(dd.sets)} sets</span>` : ''}${dd.range ? html`<span>${fmt.range(dd.range, e.unit, e.perSide)}</span>` : ''}</span></span>
            <span class="list-row-chev">${icon('chevron', 18)}</span></button>`;
        })}</div>` : ''}

      ${arrLen(path.safety) ? html`<h2 class="section-title">Stay safe</h2>
        <div class="banner banner-warn skills-safety">${icon('alert', 20)}<div class="banner-text"><ul class="bullets warn">${arr(path.safety).map(t => html`<li>${t}</li>`)}</ul></div></div>` : ''}
    </div>`);

    const stage = el.querySelector('.fig-stage[data-fig]');
    if (stage) A.figure.mount(stage, stage.getAttribute('data-fig'), {});

    A.actions(el, {
      ex(b) { A.open('exercise', b.getAttribute('data-id')); },
      find(b) { openPlacement(b.getAttribute('data-id')); },
      retake(b) { openPlacement(b.getAttribute('data-id')); },
      plan(b) { openAddToPlan(b.getAttribute('data-id'), Number(b.getAttribute('data-step'))); },
      change(b) { return changeStep(b.getAttribute('data-id')); },
      next(b) { return nextStep(b.getAttribute('data-id')); }
    });

    if (pendingFocus) {
      const t = el.querySelector(pendingFocus);
      pendingFocus = null;
      if (t) { try { t.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }
  }

  async function changeStep(id) {
    const path = A.lib.path(id);
    if (!path || !arrLen(path.steps)) return;
    const pr = progress(path);
    const v = await A.pick({
      title: 'Change step',
      sub: 'Pick the step you are working on now.',
      value: pr.started ? pr.cur : undefined,
      options: path.steps.map((s, i) => { const e = exOf(s.exerciseId); return { value: i, label: (i + 1) + '. ' + stepName(s), sub: e && LEVELS[e.level] ? LEVELS[e.level] : undefined }; })
    });
    if (v === null || v === undefined) return;
    setLevel(path, v);
  }

  async function nextStep(id) {
    const path = A.lib.path(id);
    if (!path || !arrLen(path.steps)) return;
    const pr = progress(path);
    if (!pr.started || pr.complete) return;
    const step = path.steps[pr.cur];
    const nextS = path.steps[pr.cur + 1];
    const ok = await A.confirm(nextS
      ? { title: 'Move on to ' + stepName(nextS) + '?', text: 'Only move on when you have met the standard: ' + step.standard, ok: 'Yes, next step', cancel: 'Not yet' }
      : { title: 'Mark ' + path.name + ' as reached?', text: 'This is the last step. Only say yes when you have met the standard: ' + step.standard, ok: 'Yes, I have reached it', cancel: 'Not yet' });
    if (!ok) return;
    setLevel(path, pr.cur + 1);
    A.toast(nextS ? 'Moved on to ' + stepName(nextS) + '.' : 'Goal reached: ' + path.name + '.');
  }

  /* ------------------------------------------------------------------ registration */
  A.registerScreen('skills', { render: renderList, emptyDetail: renderEmptyDetail });
  A.registerView('path', {
    title(id) { const p = A.lib.path(id); return p ? p.name : 'Skill'; },
    render: renderPath
  });

  window.CaliSkills = { openPlacement, openAddToPlan, dosageWords, progress };
})();
