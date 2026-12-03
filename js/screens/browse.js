/*
 * js/screens/browse.js  ->  window.CaliBrowse        The Library tab and the 'exercise' detail view.
 * Classic script, one IIFE. Needs CaliApp, CaliLib, CaliStore, CaliLogic (and optionally CaliCharts, CaliFigure).
 * Styles: css/browse.css (every selector is scoped under .lib-screen, .lib-view, .lib-sheet-body or .lib-empty).
 *
 * LIBRARY TAB (registerScreen 'library')
 *   Header with the exercise count (library + custom), a search field (matches name, muscles and equipment, every
 *   word must match, case-insensitive, filters as you type without re-rendering the field) and a row of category
 *   chips (All + CaliLib.CATEGORIES, aria-pressed). The list is grouped by category; inside a group the exercises of
 *   one progression line (CaliLib.chain) stay together, easiest first. A row is
 *   <button class="list-row" data-action="ex" data-id="<exerciseId>"> with the figure thumbnail, the name (+ a "Yours"
 *   badge for custom exercises), "Level n / measured in / main equipment" and, when logged, the best set.
 *   Below the list: "Add your own exercise" (a sheet: name, category, reps or seconds, each side; saved with
 *   CaliStore.upsert('custom', { id, name, category, unit, perSide })) and "Glossary" (CaliLib.GLOSSARY in a sheet).
 *   Desktop emptyDetail: an invitation to pick an exercise with three suggested starting moves.
 *   UI state that survives re-renders (module level, not data): the search text and the chosen category.
 *
 * EXERCISE VIEW (registerView 'exercise'; open it with CaliApp.open('exercise', exerciseId) from anywhere)
 *   Figure card, header (category, level 1 to 5, equipment, muscles, summary), How to do it (set up + cues), Common
 *   mistakes ("Mistake - fix" split on the spaced hyphen), How to practise (text + dosage tiles + the golden rule),
 *   Progression (ladder of the whole chain, easier / harder cards, "Move up when", paths, alternatives), Safety,
 *   Your history (best, goal bar, "Edit goal" saved to settings.goals[id], chart, last five sessions) and a sticky
 *   action bar: "Add to today" and "Add to my plan...". Drills (kind 'drill') have neither action nor history.
 *   Custom exercises (CaliStore custom, expanded by CaliApp.exercise) show their unit, history, the actions and
 *   Rename / Delete (delete keeps logged history; the toast offers Undo). An unknown id shows a tidy empty state.
 *   Moving to another exercise from inside the view: CaliApp.open on phones, CaliApp.replace on desktop.
 *   Session rows open CaliApp.open('session', sessionId); path chips open CaliApp.open('path', pathId).
 *
 * DATA THIS SCREEN WRITES: custom (upsert / remove), settings.goals[id], plans (CaliLogic.addItem / removeItem,
 * saved with CaliStore.save('plans')), and today's session (CaliApp.session.ensure + CaliLogic.addExercise + save).
 * It reads fresh from the store on every render and never keeps a record between renders.
 *
 * Public: window.CaliBrowse = { openGlossary(term?) }
 */
(function () {
  'use strict';
  const A = window.CaliApp;
  const { html, raw, fmt, icon } = A;
  const S = () => A.store;
  const G = () => A.logic;
  const L = () => A.lib;
  const DASH = '–';

  const EQUIP = {
    bar: 'Pull-up bar', chairs: 'Two chairs', wall: 'Wall', box: 'Box or chair', table: 'Sturdy table',
    parallettes: 'Parallettes', band: 'Resistance band', doorframe: 'Doorframe', rings: 'Rings'
  };
  const LEVELS = ['', 'Beginner', 'Novice', 'Intermediate', 'Advanced', 'Elite'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const ui = { q: '', cat: 'all' };
  const thumbCache = new Map();
  const bound = new WeakSet();

  /* ============================================================== small helpers */
  const eqLabel = k => EQUIP[k] || String(k);
  const cap = s => { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); };
  function span(r) {
    if (!Array.isArray(r)) return r == null ? '' : String(r);
    const a = r[0], b = r.length > 1 ? r[1] : r[0];
    return Number(a) === Number(b) ? String(a) : a + DASH + b;
  }
  function thumb(id, size) {
    const k = id + ':' + size;
    if (!thumbCache.has(k)) thumbCache.set(k, A.figure.thumb(id, { size }));
    return thumbCache.get(k);
  }
  function measuredIn(e) {
    const u = e.unit === 'sec' ? 'Seconds' : 'Reps';
    return e.perSide ? u + ' each side' : u;
  }
  function levelDots(n) {
    return html`<span class="lib-level" role="img" aria-label="Level ${n} of 5">${[1, 2, 3, 4, 5].map(i => html`<i class="${i <= n ? 'is-on' : ''}"></i>`)}</span>`;
  }
  function splitMistake(s) {
    const m = /^(.*?)\s+[-–—]\s+(.*)$/.exec(String(s || ''));
    return m ? { bad: m[1], fix: cap(m[2]) } : { bad: String(s || ''), fix: '' };
  }
  function unitShort(e) { return e.unit === 'sec' ? 's' : 'reps'; }
  function hay(e) {
    const eq = e.equipment || [];
    return [e.name].concat(e.muscles || [], eq, eq.map(eqLabel)).join(' ').toLowerCase();
  }
  function goTo(id) { if (A.isDesktop()) A.replace('exercise', id); else A.open('exercise', id); }
  /* "Open Today" after "Add to today". When Today was showing one particular session of today (opened with "Edit this
     session" or "Start that session"), the exercise went into that one, so that one is opened again. */
  function openToday() {
    const id = A.state.todaySessionId;
    const s = id ? S().get('sessions', id) : null;
    A.showDay(null, s && s.date === A.today() ? id : null);
  }
  function cleanName(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  function nameError(name, selfId) {
    if (!name) return 'Give it a name first.';
    if (name.length > 60) return 'Keep the name under 60 characters.';
    const low = name.toLowerCase();
    if (A.exercises().some(x => x.id !== selfId && String(x.name).toLowerCase() === low)) return 'You already have an exercise with that name.';
    return '';
  }

  /* ============================================================== glossary */
  function openGlossary(term) {
    const list = L().GLOSSARY || [];
    const want = term ? list.findIndex(g => g.term.toLowerCase().indexOf(String(term).toLowerCase()) === 0) : -1;
    const h = A.sheet({
      title: 'Glossary', sub: 'Calisthenics words in plain English.',
      body: html`<dl class="lib-sheet-body lib-gloss">${list.map((g, i) => html`<div class="lib-gloss-item${i === want ? ' is-focus' : ''}"><dt>${g.term}</dt><dd>${g.text}</dd></div>`)}</dl>`
    });
    if (want >= 0) {
      const node = h.body.querySelectorAll('.lib-gloss-item')[want];
      if (node) { try { node.scrollIntoView({ block: 'start' }); } catch (e) { /* ignore */ } }
    }
    return h;
  }

  /* ============================================================== library list */
  function buildGroups() {
    const all = A.exercises();
    const terms = ui.q.toLowerCase().split(/\s+/).filter(Boolean);
    const cats = L().CATEGORIES.map(c => ({ id: c.id, label: c.label }));
    const known = id => cats.some(c => c.id === id);
    const list = all.filter(e => (ui.cat === 'all' || e.category === ui.cat) && terms.every(t => hay(e).indexOf(t) >= 0));
    if (list.some(e => !known(e.category))) cats.push({ id: 'other', label: 'Other' });
    const groups = [];
    cats.forEach(c => {
      const inGroup = list.filter(e => (known(e.category) ? e.category : 'other') === c.id);
      if (!inGroup.length) return;
      const byId = new Map(inGroup.map(e => [e.id, e]));
      const placed = new Set();
      const ordered = [];
      inGroup.forEach(e => {
        if (placed.has(e.id)) return;
        const chain = L().chain(e.id).filter(id => byId.has(id));
        (chain.length ? chain : [e.id]).forEach(id => {
          if (!placed.has(id)) { placed.add(id); ordered.push(byId.get(id)); }
        });
      });
      groups.push({ cat: c, items: ordered });
    });
    return { total: all.length, shown: list.length, groups };
  }

  function rowHtml(e, best) {
    const eq = e.equipment && e.equipment.length ? eqLabel(e.equipment[0]) + (e.equipment.length > 1 ? ' +' + (e.equipment.length - 1) : '') : 'No equipment';
    const first = e.kind === 'drill' ? 'Drill' : e.custom ? 'Your own' : 'Level ' + e.level;
    const trail = best && best.value != null
      ? html`<span class="list-row-trail lib-best"><span class="lib-best-val"><span class="num">${fmt.value(best.value, e.unit).split(' ')[0]}</span><small>${unitShort(e)}</small></span><span class="lib-best-label">Best</span></span>`
      : '';
    return html`<button type="button" class="list-row lib-row" data-action="ex" data-id="${e.id}">
      <span class="list-row-lead">${thumb(e.id, 48)}</span>
      <span class="list-row-main"><span class="list-row-title">${e.name}${e.custom ? html` <span class="badge lib-yours">Yours</span>` : ''}</span>
        <span class="list-row-sub meta"><span>${first}</span><span>${measuredIn(e)}</span><span>${eq}</span></span></span>
      ${trail}<span class="list-row-chev">${icon('chevron', 18)}</span></button>`;
  }

  function listHtml(res) {
    if (!res.shown) {
      const what = ui.q.trim() ? html`Nothing matches <strong>${ui.q.trim()}</strong>${ui.cat !== 'all' ? ' in this category' : ''}.` : 'This category is empty.';
      return html`<div class="empty"><div class="empty-icon">${icon('search', 26)}</div><p class="empty-title">No exercises found</p>
        <p class="empty-text">${what} Try a muscle, a piece of equipment or part of a name.</p>
        <button type="button" class="btn btn-secondary" data-action="clear">Clear search</button></div>`;
    }
    const bests = G().bests(S().sessions()) || {};
    return html`${res.groups.map(g => html`<section class="lib-group cat-${g.cat.id}" aria-label="${g.cat.label}">
      <h2 class="section-title lib-group-title"><span class="lib-group-name"><i class="lib-dot"></i>${g.cat.label}</span><span class="section-title-aside">${g.items.length}</span></h2>
      <div class="list">${g.items.map(e => rowHtml(e, bests[e.id]))}</div></section>`)}`;
  }

  function chipsHtml() {
    const chips = [{ id: 'all', label: 'All' }].concat(L().CATEGORIES);
    return html`${chips.map(c => html`<button type="button" class="chip lib-chip cat-${c.id}" data-action="cat" data-cat="${c.id}" aria-pressed="${ui.cat === c.id ? 'true' : 'false'}">${c.label}</button>`)}`;
  }

  function fillResults(el) {
    const res = buildGroups();
    const box = el.querySelector('.lib-results');
    if (box) { A.figure.cleanup(box); box.innerHTML = String(listHtml(res)); }
    const count = el.querySelector('.lib-count');
    if (count) count.textContent = (ui.q.trim() || ui.cat !== 'all') && res.shown ? 'Showing ' + res.shown + ' of ' + res.total + ' exercises' : '';
  }

  function syncChips(el) {
    el.querySelectorAll('.lib-chip').forEach(b => b.setAttribute('aria-pressed', b.getAttribute('data-cat') === ui.cat ? 'true' : 'false'));
  }

  function openAdd(el) {
    let unit = 'reps';
    const cats = L().CATEGORIES;
    const h = A.sheet({
      title: 'Add your own exercise', sub: 'For a move that is not in the library. You can log it like any other.',
      body(bodyEl, handle) {
        bodyEl.innerHTML = String(html`<div class="lib-sheet-body lib-form stack">
          <label class="field"><span class="field-label">Name</span><input class="input" data-ref="name" maxlength="60" autocomplete="off" placeholder="For example Ring support hold"></label>
          <label class="field"><span class="field-label">Category</span><span class="select-wrap"><select class="select" data-ref="cat">${cats.map(c => html`<option value="${c.id}"${c.id === 'push' ? raw(' selected') : ''}>${c.label}</option>`)}</select></span></label>
          <div class="field"><span class="field-label" id="lib-unit-label">Count it in</span>
            <div class="seg" role="radiogroup" aria-labelledby="lib-unit-label">
              <button type="button" class="seg-btn" role="radio" data-action="unit" data-unit="reps" aria-checked="true">Reps</button>
              <button type="button" class="seg-btn" role="radio" data-action="unit" data-unit="sec" aria-checked="false">Seconds</button>
            </div></div>
          <label class="check-row"><input type="checkbox" class="tick" data-ref="side"><span class="check-row-text">Done on each side, one side at a time</span></label>
          <p class="field-hint lib-form-msg" role="alert" data-ref="msg"></p></div>`);
        A.actions(bodyEl, {
          unit(b) {
            unit = b.getAttribute('data-unit') === 'sec' ? 'sec' : 'reps';
            bodyEl.querySelectorAll('[data-action="unit"]').forEach(x => {
              const on = x === b;
              x.setAttribute('aria-checked', on ? 'true' : 'false');
            });
          }
        });
        bodyEl.querySelector('[data-ref="name"]').addEventListener('keydown', ev => {
          if (ev.key === 'Enter') { ev.preventDefault(); const b = handle.el.querySelector('[data-sheet-act="0"]'); if (b) b.click(); }
        });
        setTimeout(() => { const n = bodyEl.querySelector('[data-ref="name"]'); if (n && n.isConnected) n.focus(); }, 60);
      },
      actions: [
        {
          label: 'Add exercise', kind: 'primary', onTap(handle) {
            const b = handle.body;
            const name = cleanName(b.querySelector('[data-ref="name"]').value);
            const err = nameError(name, null);
            const msg = b.querySelector('[data-ref="msg"]');
            if (err) { msg.textContent = err; b.querySelector('[data-ref="name"]').focus(); return false; }
            const rec = { id: S().uid('c'), name, category: b.querySelector('[data-ref="cat"]').value, unit, perSide: b.querySelector('[data-ref="side"]').checked };
            S().upsert('custom', rec);
            ui.q = ''; ui.cat = 'all';
            A.refresh('screen');
            A.toast('Added ' + name, { action: { label: 'Open', onTap() { A.open('exercise', rec.id); } } });
          }
        },
        { label: 'Cancel', kind: 'plain', onTap() { /* closes */ } }
      ]
    });
    return h;
  }

  const handlers = {
    ex(b) { A.open('exercise', b.getAttribute('data-id')); },
    cat(b) {
      const root = b.closest('.lib-screen');
      ui.cat = b.getAttribute('data-cat') || 'all';
      if (root) { syncChips(root); fillResults(root); }
    },
    clear(b) {
      const root = b.closest('.lib-screen');
      ui.q = ''; ui.cat = 'all';
      if (!root) return;
      const inp = root.querySelector('.lib-search-input');
      if (inp) { inp.value = ''; inp.focus(); }
      syncChips(root); fillResults(root);
    },
    add(b) { openAdd(b); },
    glossary() { openGlossary(); }
  };

  function renderLibrary(el) {
    const ae = document.activeElement;
    const hadFocus = !!(ae && ae.classList && ae.classList.contains('lib-search-input') && el.contains(ae));
    const sel = hadFocus ? [ae.selectionStart, ae.selectionEnd] : null;
    const total = A.exercises().length;
    A.figure.cleanup(el);
    el.innerHTML = html`<div class="lib-screen">${A.header('Library', total + (total === 1 ? ' exercise' : ' exercises'))}
      <div class="lib-tools">
        <div class="lib-search"><span class="lib-search-icon">${icon('search', 20)}</span>
          <input class="input lib-search-input" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Search name, muscle or equipment" aria-label="Search the library" value="${ui.q}"></div>
        <div class="chip-group scroll lib-chips" role="group" aria-label="Category">${chipsHtml()}</div>
        <p class="lib-count" aria-live="polite"></p>
      </div>
      <div class="lib-results"></div>
      <div class="list lib-extras">
        <button type="button" class="list-row" data-action="add"><span class="list-row-lead lib-extra-lead">${icon('plus', 22)}</span>
          <span class="list-row-main"><span class="list-row-title">Add your own exercise</span><span class="list-row-sub">A move that is not in the library</span></span><span class="list-row-chev">${icon('chevron', 18)}</span></button>
        <button type="button" class="list-row" data-action="glossary"><span class="list-row-lead lib-extra-lead">${icon('info', 22)}</span>
          <span class="list-row-main"><span class="list-row-title">Glossary</span><span class="list-row-sub">RIR, tuck, hollow body and other terms explained</span></span><span class="list-row-chev">${icon('chevron', 18)}</span></button>
      </div></div>`;
    fillResults(el);
    A.actions(el, handlers);
    if (!bound.has(el)) {
      bound.add(el);
      el.addEventListener('input', ev => {
        const t = ev.target;
        if (!t || !t.classList || !t.classList.contains('lib-search-input')) return;
        ui.q = t.value;
        fillResults(el);
      });
    }
    if (hadFocus) {
      const inp = el.querySelector('.lib-search-input');
      if (inp) { inp.focus({ preventScroll: true }); try { inp.setSelectionRange(sel[0], sel[1]); } catch (e) { /* ignore */ } }
    }
  }

  function renderInvite(el) {
    const picks = ['tuck-l-sit', 'box-pike-hold', 'pike-push-up'].map(id => A.exercise(id)).filter(Boolean);
    el.innerHTML = html`<div class="lib-empty">${icon('library', 30)}
      <h2 class="lib-empty-title">Pick an exercise</h2>
      <p class="lib-empty-text">Open any move to see an animated model, how to set up, what to practise and how much to do.</p>
      ${picks.length ? html`<p class="lib-empty-kicker">Good places to start</p><div class="lib-empty-list">${picks.map(e => html`<button type="button" class="list-row" data-action="ex" data-id="${e.id}"><span class="list-row-lead">${thumb(e.id, 48)}</span><span class="list-row-main"><span class="list-row-title">${e.name}</span><span class="list-row-sub">${e.summary ? e.summary.split('.')[0] : ''}</span></span><span class="list-row-chev">${icon('chevron', 18)}</span></button>`)}</div>` : ''}</div>`;
    A.actions(el, { ex(b) { A.open('exercise', b.getAttribute('data-id')); } });
  }

  A.registerScreen('library', { render: renderLibrary, emptyDetail: renderInvite });

  /* ============================================================== exercise view: sections */
  function figureHtml(e) {
    if (e.custom) {
      const c = A.cat(e);
      return html`<div class="lib-fig lib-fig-custom cat-${c.id}">${A.figure.thumb(e.id, { size: 96 })}<p>Your own exercise</p></div>`;
    }
    return html`<div class="fig-stage lib-fig" data-ref="fig"></div>`;
  }

  function headHtml(e) {
    const c = A.cat(e);
    const eq = e.equipment || [];
    return html`<header class="lib-head">
      <div class="lib-tags"><span class="tag tag-dot cat-${c.id}">${c.label}</span>${e.kind === 'drill' ? html`<span class="badge">Drill</span>` : ''}${e.custom ? html`<span class="badge lib-yours">Yours</span>` : ''}</div>
      <h2 class="lib-name">${e.name}</h2>
      ${e.custom ? '' : html`<div class="lib-levelrow">${levelDots(e.level)}<span>Level ${e.level} of 5 ${DASH} ${LEVELS[e.level] || ''}</span></div>`}
      <dl class="lib-facts">
        <div><dt>Counted in</dt><dd>${measuredIn(e)}</dd></div>
        ${e.custom ? '' : html`<div><dt>You need</dt><dd>${eq.length ? html`<span class="lib-pills">${eq.map(k => html`<span class="lib-pill">${eqLabel(k)}</span>`)}</span>` : html`<span class="lib-pill is-none">No equipment</span>`}</dd></div>`}
        ${e.muscles && e.muscles.length ? html`<div><dt>Works</dt><dd>${cap(e.muscles.join(', '))}</dd></div>` : ''}
      </dl>
      ${e.summary ? html`<p class="lib-summary">${e.summary}</p>` : ''}</header>`;
  }

  function customNote() {
    return html`<div class="banner banner-info">${icon('info', 20)}<div class="banner-text">This is your own exercise, so it has no step-by-step guide. Add it to a session and log your sets: your best and your history will show up below.</div></div>`;
  }

  function howHtml(e) {
    if (!(e.setup && e.setup.length) && !(e.cues && e.cues.length)) return '';
    return html`<section class="card lib-card"><h3 class="card-title">How to do it</h3>
      ${e.setup && e.setup.length ? html`<h4 class="lib-sub">Set up</h4><ol class="numbered">${e.setup.map(x => html`<li>${x}</li>`)}</ol>` : ''}
      ${e.cues && e.cues.length ? html`<h4 class="lib-sub">Cues</h4><ul class="bullets">${e.cues.map(x => html`<li>${x}</li>`)}</ul>` : ''}</section>`;
  }

  function mistakesHtml(e) {
    if (!(e.mistakes && e.mistakes.length)) return '';
    return html`<section class="card lib-card"><h3 class="card-title">Common mistakes</h3>
      <ul class="bullets warn lib-mistakes">${e.mistakes.map(m => { const p = splitMistake(m); return html`<li><strong>${p.bad}</strong>${p.fix ? html`<span class="lib-fix">${p.fix}</span>` : ''}</li>`; })}</ul></section>`;
  }

  function dose(label, value, unit, extra) {
    return html`<div class="lib-dose"><div class="lib-dose-label">${label}${extra || ''}</div><div class="lib-dose-value">${value}${unit ? html`<small>${unit}</small>` : ''}</div></div>`;
  }
  function practiceHtml(e) {
    const d = e.dosage;
    if (!d) return '';
    const tiles = [];
    tiles.push(dose('Sets', fmt.sets(d.sets), ''));
    tiles.push(e.unit === 'sec'
      ? dose('Time', span(d.range), e.perSide ? 's each side' : 's')
      : dose('Reps', span(d.range), e.perSide ? 'each side' : ''));
    if (d.restSec && Number(d.restSec[1]) > 0) tiles.push(dose('Rest', span(d.restSec), 's'));
    if (e.kind !== 'drill' && d.rir) {
      tiles.push(dose('Effort', 'RIR ' + fmt.rir(d.rir), 'reps left', html`<button type="button" class="lib-info" data-action="rir" aria-label="What does RIR mean?">${icon('info', 16)}</button>`));
    }
    if (d.perWeek) tiles.push(dose('Times a week', span(d.perWeek), ''));
    return html`<section class="card lib-card"><h3 class="card-title">How to practise</h3>
      ${e.practice ? html`<p class="lib-practice">${e.practice}</p>` : ''}
      <div class="lib-doses">${tiles}</div>
      ${e.kind === 'drill' ? '' : html`<p class="lib-rule">${L().RULES.goldenRule}</p>`}</section>`;
  }

  function stepHtml(id, cur, bests, settings) {
    const x = A.exercise(id);
    if (!x) return '';
    const i = L().chain(cur).indexOf(id);
    const b = bests[id];
    const reached = b && G().goalFor(settings, id) != null && b.value >= G().goalFor(settings, id);
    const inner = html`<span class="lib-step-dot">${i + 1}</span><span class="lib-step-name">${x.name}</span>
      ${id === cur ? html`<span class="lib-step-tag">You are here</span>` : b ? html`<span class="lib-step-best">${reached ? html`<span class="lib-check" role="img" aria-label="Goal reached">${icon('check', 14)}</span>` : ''}${fmt.value(b.value, x.unit)}</span>` : ''}`;
    return id === cur
      ? html`<li class="lib-step is-current" aria-current="step"><div class="lib-step-row">${inner}</div></li>`
      : html`<li class="lib-step"><button type="button" class="lib-step-row" data-action="goto" data-id="${id}">${inner}</button></li>`;
  }

  function neighbourHtml(id, kind) {
    const x = id && A.exercise(id);
    if (!x) return '';
    return html`<button type="button" class="card card-tap lib-near" data-action="goto" data-id="${id}">${thumb(id, 56)}
      <span class="lib-near-main"><span class="lib-near-kicker">${kind === 'prev' ? 'Easier' : 'Harder'}</span><span class="lib-near-name">${x.name}</span></span>${icon('chevron', 18)}</button>`;
  }

  function altRow(e, id) {
    const x = A.exercise(id);
    if (!x) return '';
    const missing = (e.equipment || []).filter(q => (x.equipment || []).indexOf(q) < 0).map(q => eqLabel(q).toLowerCase());
    const lead = missing.length ? 'No ' + missing.join(' or ') + '? Try' : 'Cannot do this one? Try';
    return html`<button type="button" class="list-row lib-alt" data-action="goto" data-id="${id}"><span class="list-row-lead">${thumb(id, 48)}</span>
      <span class="list-row-main"><span class="list-row-sub">${lead}</span><span class="list-row-title">${x.name}</span></span><span class="list-row-chev">${icon('chevron', 18)}</span></button>`;
  }

  function progressionHtml(e, bests, settings) {
    const chain = L().chain(e.id);
    const paths = (e.paths || []).map(pid => L().path(pid)).filter(Boolean);
    const alts = (e.alt || []).filter(id => A.exercise(id));
    if (chain.length < 2 && !paths.length && !alts.length) return '';
    return html`<section class="card lib-card"><h3 class="card-title">Progression</h3>
      ${chain.length > 1 ? html`<p class="lib-lead">Moves in this line, easiest first. Stay on a step until you own it.</p>
        <ol class="lib-ladder">${chain.map(id => stepHtml(id, e.id, bests, settings))}</ol>
        <div class="lib-nears">${neighbourHtml(e.prev, 'prev')}${neighbourHtml(e.next, 'next')}</div>` : ''}
      ${e.next && e.nextWhen ? html`<div class="banner banner-info lib-moveup">${icon('arrow-up', 20)}<div class="banner-text"><strong>Move up when:</strong> ${e.nextWhen.replace(/^Move up when\s+/i, '')}</div></div>` : ''}
      ${paths.length ? html`<h4 class="lib-sub">Part of these skill paths</h4><div class="chip-group">${paths.map(p => html`<button type="button" class="chip" data-action="path" data-id="${p.id}">${p.name}${icon('chevron', 14)}</button>`)}</div>` : ''}
      ${alts.length ? html`<h4 class="lib-sub">Swap it if you need to</h4><div class="list">${alts.map(id => altRow(e, id))}</div>` : ''}</section>`;
  }

  function safetyHtml(e) {
    if (!e.safety) return '';
    return html`<div class="banner banner-warn lib-safety" role="note">${icon('alert', 20)}<div class="banner-text"><strong>Safety</strong> ${e.safety}</div></div>`;
  }

  function shortDate(d) { return fmt.date(d, 'short').replace(/^[A-Za-z]{3}\s/, ''); }

  function chartHtml(hist, e, goal) {
    const C = window.CaliCharts;
    if (!C || typeof C.line !== 'function' || hist.length < 2) return '';
    const pts = hist.slice(0, 14).reverse().map(h => ({ label: shortDate(h.date), value: h.best }));
    let svg = '';
    try { svg = C.line(pts, { height: 150, unit: e.unit === 'sec' ? ' s' : '', goal: goal || undefined }); } catch (err) { console.warn('[CaliLog] chart failed', err); }
    return typeof svg === 'string' && svg ? html`<div class="lib-chart"><h4 class="lib-sub">Best set each session</h4>${raw(svg)}</div>` : '';
  }

  function histRow(h, e) {
    const vals = h.sets.map(s => s.value).filter(v => v != null);
    return html`<button type="button" class="list-row lib-hist-row" data-action="session" data-id="${h.sessionId}">
      <span class="list-row-main"><span class="list-row-title">${fmt.date(h.date, 'short')}</span>
        <span class="list-row-sub lib-sets"><span class="lib-vals tnum">${vals.map(v => html`<span>${v}</span>`)}<small>${unitShort(e)}</small></span>${h.avgRir != null ? html`<span class="lib-rir">RIR ${fmt.rir(h.avgRir)}</span>` : ''}${h.pain ? html`<span class="lib-pain">${icon('alert', 14)}Pain flagged</span>` : ''}</span>
        ${h.note ? html`<span class="lib-note">${icon('note', 14)}<span>${h.note}</span></span>` : ''}</span>
      <span class="list-row-chev">${icon('chevron', 18)}</span></button>`;
  }

  function historyHtml(e) {
    const sessions = S().sessions();
    const settings = S().data.settings || {};
    const hist = G().history(sessions, e.id);
    const gp = G().goalProgress(sessions, settings, e.id);
    const goalTxt = gp.goal != null ? fmt.value(gp.goal, e.unit) : null;
    if (!hist.length) {
      return html`<section class="card lib-card"><h3 class="card-title">Your history</h3>
        <p class="lib-empty-line">Your best set, your progress towards a goal and a chart will appear here after your first logged set.</p>
        <div class="lib-goalrow"><span class="lib-goaltext">${goalTxt ? html`Goal: <strong>${goalTxt}</strong>${e.goalPhase && settings.goals && settings.goals[e.id] == null ? ' (planned for ' + e.goalPhase.charAt(0).toLowerCase() + e.goalPhase.slice(1) + ')' : ''}` : 'No goal set yet.'}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-action="goal">${goalTxt ? 'Edit goal' : 'Set a goal'}</button></div></section>`;
    }
    const best = gp.best;
    const pct = Math.round((gp.pct || 0) * 100);
    const bestNum = fmt.value(best, e.unit).split(' ');
    const goalNum = goalTxt ? goalTxt.split(' ') : null;
    return html`<section class="card lib-card"><h3 class="card-title">Your history</h3>
      <div class="stats lib-stats">
        <div class="stat"><div class="stat-value accent">${bestNum[0]}<span class="stat-unit">${bestNum.slice(1).join(' ')}</span></div><div class="stat-label">Best set</div></div>
        <div class="stat"><div class="stat-value">${goalNum ? goalNum[0] : DASH}${goalNum ? html`<span class="stat-unit">${goalNum.slice(1).join(' ')}</span>` : ''}</div><div class="stat-label">Goal</div></div>
        <div class="stat"><div class="stat-value">${hist.length}</div><div class="stat-label">${hist.length === 1 ? 'Session' : 'Sessions'}</div></div>
      </div>
      ${gp.goal != null ? html`<div class="lib-goal"><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Progress to your goal"><div class="bar-fill" style="--p:${Math.min(100, pct)}%"></div></div></div>` : ''}
      <div class="lib-goalrow"><span class="lib-goaltext">${gp.goal == null ? 'No goal set. Add one to track your progress.' : gp.reached ? html`<strong>Goal reached.</strong> ${e.next ? 'Check the progression above when you are ready to move up.' : 'Keep it sharp.'}` : html`${pct}% of the way to <strong>${goalTxt}</strong>`}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-action="goal">${gp.goal == null ? 'Set a goal' : 'Edit goal'}</button></div>
      ${chartHtml(hist, e, gp.goal)}
      <h4 class="lib-sub">Last ${Math.min(5, hist.length) === 1 ? 'session' : Math.min(5, hist.length) + ' sessions'}</h4>
      <div class="card-flush lib-hist"><div class="list-inset">${hist.slice(0, 5).map(h => histRow(h, e))}</div></div></section>`;
  }

  function manageHtml() {
    return html`<section class="card lib-card"><h3 class="card-title">Your exercise</h3>
      <div class="btn-row"><button type="button" class="btn btn-secondary" data-action="rename">${icon('edit', 18)}Rename</button>
      <button type="button" class="btn btn-danger" data-action="delete">${icon('trash', 18)}Delete</button></div></section>`;
  }

  /* Plan items are resolved through CaliLib only (CaliLogic.exOf), so a custom exercise put into a plan would never
     show on Today: "Add to my plan" is offered for library exercises only. "Add to today" works for both. */
  function actionsHtml(e) {
    return html`<div class="lib-actions" role="group" aria-label="Add this exercise">
      <button type="button" class="btn btn-primary" data-action="today">${icon('plus', 18)}Add to today</button>
      ${e && e.custom ? '' : html`<button type="button" class="btn btn-secondary" data-action="plan">${icon('calendar', 18)}Add to my plan…</button>`}</div>`;
  }

  /* ============================================================== exercise view: actions */
  /* A sheet that saves re-renders the view, so its opener no longer exists when it closes: put focus on the new button. */
  function refocus(act) {
    return () => {
      // A.refresh() renders on the next frame, so wait for it (one-shot) before looking for the new button.
      const go = () => {
        const t = document.querySelector('.lib-view [data-action="' + act + '"]');
        if (t) { try { t.focus({ preventScroll: true }); } catch (err) { /* ignore */ } }
      };
      if (window.requestAnimationFrame) window.requestAnimationFrame(() => window.requestAnimationFrame(go)); else setTimeout(go, 50);
    };
  }

  function addToToday(e) {
    const date = A.today();
    const has = s => !!(s && Array.isArray(s.items) && s.items.some(i => i.exerciseId === e.id));
    const found = A.session.find(date);
    if (has(found)) {
      A.toast(e.name + ' is already in today’s session.', { action: { label: 'Open Today', onTap: openToday } });
      return;
    }
    /* no session yet: if today's plan already has the move, say so without creating an empty session */
    if (!found) {
      const hit = G().dayFor(S().data.plans, date);
      const items = hit && hit.day && Array.isArray(hit.day.items) ? hit.day.items : [];
      if (items.some(i => i && i.exerciseId === e.id)) {
        A.toast(e.name + ' is already in today’s session.', { action: { label: 'Open Today', onTap: openToday } });
        return;
      }
    }
    const s = A.session.ensure(date);
    if (has(s)) { A.toast(e.name + ' is already in today’s session.', { action: { label: 'Open Today', onTap: openToday } }); return; }
    const wasFinished = s.finishedAt != null;
    G().addExercise(s, e.id, e);
    if (wasFinished) s.finishedAt = null;
    A.session.save(s);
    A.refresh('screen');
    A.toast('Added ' + e.name + ' to today' + (wasFinished ? '. Your finished session is open again.' : '.'), { action: { label: 'Open Today', onTap: openToday } });
  }

  function addToPlan(e) {
    const plans = S().data.plans;
    const prog = G().programme(plans);
    const days = prog ? (prog.days || []).filter(d => d.type !== 'rest') : [];
    if (!prog || !days.length) { A.toast('There is no training day to add to in this programme.', { error: true }); return; }
    const dayName = d => (d.dow != null ? WEEKDAYS[d.dow] : d.title);
    A.sheet({
      onClose: refocus('plan'), title: 'Add to my plan', sub: 'Pick the days of your ' + prog.name + ' that should include ' + e.name + '.',
      body: html`<div class="lib-sheet-body lib-form stack-sm" role="group" aria-label="Days">${days.map(d => {
        const has = (d.items || []).some(i => i.exerciseId === e.id);
        return html`<label class="check-row lib-day"><input type="checkbox" class="tick" value="${d.id}"${has ? raw(' checked disabled') : ''}>
          <span class="check-row-text"><span class="lib-day-name">${dayName(d)}</span>${d.dow != null ? html`<span class="lib-day-sub">${d.title}</span>` : ''}${has ? html`<span class="lib-day-sub">Already in this day</span>` : ''}</span></label>`;
      })}<p class="field-hint lib-form-msg" role="alert" data-ref="msg"></p></div>`,
      actions: [
        {
          label: 'Add to plan', kind: 'primary', onTap(handle) {
            const ids = Array.from(handle.body.querySelectorAll('input:checked:not(:disabled)')).map(x => x.value);
            if (!ids.length) { handle.body.querySelector('[data-ref="msg"]').textContent = 'Choose at least one day.'; return false; }
            const live = S().data.plans;
            const slots = [], names = [];
            ids.forEach(did => {
              const it = G().addItem(live, prog.id, did, e.id, { exercise: e, tag: G().slotTag(e.id) });
              const d = days.find(x => x.id === did);
              if (it) { slots.push(it.slot); names.push(d ? (d.dow != null ? WEEKDAYS[d.dow].slice(0, 3) : d.title) : did); }
            });
            if (!slots.length) { A.toast('Could not add it to the plan.', { error: true }); return; }
            S().save('plans');
            A.refresh('screen');
            A.toast('Added ' + e.name + ' to ' + names.join(', ') + '.', {
              action: {
                label: 'Undo', onTap() {
                  slots.forEach(sl => G().removeItem(S().data.plans, sl));
                  S().save('plans');
                  A.refresh('screen');
                }
              }
            });
          }
        },
        { label: 'Cancel', kind: 'plain', onTap() { /* closes */ } }
      ]
    });
  }

  function editGoal(e) {
    const settings = S().data.settings;
    const own = settings.goals && Number(settings.goals[e.id]) > 0 ? Number(settings.goals[e.id]) : null;
    const unitWord = e.unit === 'sec' ? 'seconds' : 'reps';
    const fallback = e.goal != null ? fmt.value(e.goal, e.unit) : null;
    A.sheet({
      onClose: refocus('goal'), title: 'Edit goal', sub: 'The best single set that would count as owning ' + e.name + '.',
      body: html`<div class="lib-sheet-body lib-form stack">
        <label class="field"><span class="field-label">Goal in ${unitWord}</span><input class="input" type="number" inputmode="numeric" min="1" max="9999" step="1" data-ref="goal" value="${own != null ? own : ''}" placeholder="${e.goal != null ? e.goal : 'No goal'}"></label>
        <p class="field-hint">${fallback ? 'Leave it empty to use the library goal of ' + fallback + '.' : 'Leave it empty for no goal.'}</p>
        <p class="field-hint lib-form-msg" role="alert" data-ref="msg"></p></div>`,
      actions: [
        {
          label: 'Save goal', kind: 'primary', onTap(handle) {
            const raw0 = String(handle.body.querySelector('[data-ref="goal"]').value).trim();
            const st = S().data.settings;
            if (raw0 === '') { if (st.goals) delete st.goals[e.id]; }
            else {
              const n = Math.round(Number(raw0));
              if (!isFinite(n) || n < 1 || n > 9999) { handle.body.querySelector('[data-ref="msg"]').textContent = 'Enter a whole number from 1 to 9999, or leave it empty.'; return false; }
              if (!st.goals || typeof st.goals !== 'object') st.goals = {};
              st.goals[e.id] = n;
            }
            S().save('settings');
            A.refresh();
            A.toast(raw0 === '' ? 'Goal reset.' : 'Goal saved.');
          }
        },
        { label: 'Cancel', kind: 'plain', onTap() { /* closes */ } }
      ]
    });
  }

  function renameExercise(e) {
    A.sheet({
      onClose: refocus('rename'), title: 'Rename exercise', sub: 'Your logged sets keep their history under the new name.',
      body(bodyEl, handle) {
        bodyEl.innerHTML = String(html`<div class="lib-sheet-body lib-form stack"><label class="field"><span class="field-label">Name</span><input class="input" data-ref="name" maxlength="60" autocomplete="off" value="${e.name}"></label>
          <p class="field-hint lib-form-msg" role="alert" data-ref="msg"></p></div>`);
        const inp = bodyEl.querySelector('[data-ref="name"]');
        inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); const b = handle.el.querySelector('[data-sheet-act="0"]'); if (b) b.click(); } });
        setTimeout(() => { if (inp.isConnected) { inp.focus(); inp.select(); } }, 60);
      },
      actions: [
        {
          label: 'Save name', kind: 'primary', onTap(handle) {
            const name = cleanName(handle.body.querySelector('[data-ref="name"]').value);
            const err = nameError(name, e.id);
            if (err) { handle.body.querySelector('[data-ref="msg"]').textContent = err; return false; }
            const rec = S().get('custom', e.id);
            if (!rec) { A.toast('That exercise no longer exists.', { error: true }); return; }
            rec.name = name;
            S().upsert('custom', rec);
            A.refresh();
            A.toast('Renamed to ' + name + '.');
          }
        },
        { label: 'Cancel', kind: 'plain', onTap() { /* closes */ } }
      ]
    });
  }

  function deleteExercise(e) {
    A.confirm({ title: 'Delete ' + e.name + '?', text: 'It leaves your library. Sets you already logged with it stay in your history.', ok: 'Delete', danger: true }).then(ok => {
      if (!ok) return;
      const rec = S().get('custom', e.id);
      if (!rec) return;
      const copy = JSON.parse(JSON.stringify(rec));
      S().remove('custom', e.id);
      A.refresh('screen');
      A.back();
      A.toast('Deleted ' + e.name + '.', { action: { label: 'Undo', onTap() { S().upsert('custom', copy); A.refresh(); } } });
    });
  }

  /* ============================================================== exercise view */
  function renderExercise(el, id) {
    const e = A.exercise(id);
    if (!e) {
      el.innerHTML = html`<div class="lib-view"><div class="empty"><div class="empty-icon">${icon('info', 26)}</div>
        <p class="empty-title">This exercise is no longer in your library</p>
        <p class="empty-text">It may have been deleted, or it was a custom exercise from another device that has not synced yet. Anything you logged is still in your history.</p>
        <button type="button" class="btn btn-secondary" data-action="back">Go back</button></div></div>`;
      A.actions(el, { back() { A.back(); } });
      return;
    }
    const drill = e.kind === 'drill';
    const sessions = S().sessions();
    const bests = G().bests(sessions) || {};
    const settings = S().data.settings || {};
    el.innerHTML = html`<div class="lib-view">${figureHtml(e)}${headHtml(e)}${e.custom ? customNote() : ''}${howHtml(e)}${mistakesHtml(e)}${e.custom ? '' : practiceHtml(e)}${progressionHtml(e, bests, settings)}${safetyHtml(e)}${drill ? '' : historyHtml(e)}${e.custom ? manageHtml() : ''}${drill ? '' : actionsHtml(e)}</div>`;
    if (!e.custom) A.figure.mount(el.querySelector('[data-ref="fig"]'), id);
    A.actions(el, {
      goto(b) { goTo(b.getAttribute('data-id')); },
      path(b) { A.open('path', b.getAttribute('data-id')); },
      session(b) { A.open('session', b.getAttribute('data-id')); },
      rir() { openGlossary('RIR'); },
      goal() { editGoal(e); },
      today() { addToToday(e); },
      plan() { addToPlan(e); },
      rename() { renameExercise(e); },
      delete() { deleteExercise(e); }
    });
  }

  A.registerView('exercise', {
    title(id) { const e = A.exercise(id); return e ? e.name : 'Exercise'; },
    render: renderExercise
  });

  window.CaliBrowse = { openGlossary };
})();
