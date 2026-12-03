/*
 * js/app.js  ->  window.CaliApp            The CaliLog application shell.
 * Layout (phone tab bar / desktop rail + detail pane), hash router, detail stack, screen and view registration,
 * HTML helpers, icons, formatting, category colours, figure wrappers, sheets / confirm / pick / toast, the global
 * rest timer and hold stopwatch, settings (programme, plan start, theme, sound, GitHub sync, data) and the sync
 * indicator. Classic script, one IIFE, one global. Needs (loaded before it): js/library.js (CaliLib),
 * js/store.js (CaliStore), js/logic.js (CaliLogic). js/figure.js (CaliFigure) is optional at run time.
 * Started by js/boot.js (CaliApp.boot()). Styles and component classes: see the header of styles.css and
 * tools/ui-kit.html. There are no Node tests for this file (it is DOM code); it is checked in a real browser with
 * tools/browser.js (see "HOW TO CHECK" at the bottom of this header).
 *
 * =================================================================================================================
 * SCREENS AND VIEWS (how a screen file plugs in; register at script load time, before boot runs)
 *   CaliApp.registerScreen(tab, { render(el, ctx), onShow?(ctx), onHide?(), emptyDetail?(el) })
 *       tab: 'today' | 'skills' | 'library' | 'progress'. el is the tab's persistent container (.screen-body inside
 *       the scrolling .screen); the screen owns el.innerHTML. render runs when the tab is first shown, on every
 *       CaliApp.refresh() while it is visible, and again when the tab is shown after a refresh happened while it was
 *       hidden or after the date changed. onShow runs every time the tab becomes visible (after any render),
 *       onHide when it is left. emptyDetail(el) fills the desktop right-hand pane while the detail stack is empty
 *       (a quiet default is shown when it is missing). The shell keeps each tab's scroll position and restores it.
 *       If render throws, the shell logs the error and shows a tidy error card in that screen only.
 *       Start the markup with CaliApp.header(title, sub) so every tab has the same header (and the phone gear).
 *   CaliApp.registerView(view, { title(id) -> string, render(el, id, ctx), onClose?() })
 *       A detail view ('exercise', 'path', 'session', ...). The shell supplies the page, the header (back button,
 *       title from title(id), and a close button on desktop) and a scrolling body; render(el, id, ctx) fills el
 *       (.detail-body). A newly opened page starts at the top; a page you come back to keeps its scroll. onClose
 *       runs when the page leaves the stack. A view that is not registered shows "This page is not available".
 *       Phones: the page is full-screen and the tab bar is hidden while it is open (html gets class "detail-on" and
 *       --nav-h becomes 0px); a sticky footer in a view goes at bottom: calc(var(--sa-b) + var(--dock)).
 *       Desktop: the page fills the right-hand pane.
 *   ctx = { route: { tab, stack:[{view,id}] }, isDesktop: boolean, today: 'YYYY-MM-DD' (fresh at every render) }
 *   CaliApp.refresh(scope?)   scope 'screen' | 'detail' | omitted (both). Coalesced with requestAnimationFrame.
 *       'screen' re-renders the visible tab and marks the hidden tabs dirty (they re-render when next shown);
 *       'detail' re-renders the top detail page (others are marked dirty) or the desktop empty pane.
 *       The shell calls refresh() itself on CaliStore 'change' (remote data, import) and when the date changes.
 *       A re-render replaces el.innerHTML, so do not call refresh() while the user is typing in that screen.
 *   CaliApp.actions(el, handlers)   One click listener on el (added once per element; calling again replaces the
 *       handlers). A click inside an element with data-action="name" calls handlers.name(thatElement, event). The
 *       nearest data-action ancestor that has a handler wins; disabled / aria-disabled="true" elements are ignored;
 *       a handler that throws is logged and the user sees a short error toast. Put it on the persistent el once
 *       (for example in render) — never attach listeners to freshly rendered children.
 *
 * ROUTING (hash routes; the browser Back button and reloads on deep links work)
 *   #/<tab>[/<view>/<id>]*   e.g. #/today, #/library/exercise/tuck-l-sit, #/skills/path/planche/exercise/tuck-planche
 *   Unknown tabs fall back to #/today (the bad entry is replaced). Ids are URI-encoded in the hash.
 *   CaliApp.go(tab)              switch tab, clearing the detail stack (new history entry)
 *   CaliApp.open(view, id)       push a detail view (new history entry)
 *   CaliApp.replace(view, id)    replace the top detail view in place (no new entry); opens one if the stack is empty
 *   CaliApp.back()               pop one level: history.back() when the previous entry is the parent route, otherwise
 *                                the current entry is replaced by the parent (e.g. after reloading a deep link)
 *   CaliApp.closeDetail()        clear the whole stack (history.go(-n) when those entries are ours, else replace)
 *   CaliApp.route() -> { tab, stack: [ { view, id } ] }   (a copy). back(), closeDetail() and the Back button are
 *                                asynchronous: listen to the 'route' event rather than reading route() right after.
 *   CaliApp.on(event, fn) / CaliApp.off(event, fn)
 *       'route'  fn(route)                     after every route change has been applied
 *       'theme'  fn('night' | 'dawn')
 *       'layout' fn({ isDesktop })             when the window crosses the 960px breakpoint
 *   CaliApp.isDesktop() -> boolean
 *
 * HTML HELPERS (all dynamic text must go through these)
 *   CaliApp.esc(str) -> string           escapes & < > " '
 *   CaliApp.html`...${v}...` -> Raw      tagged template: every interpolated value is escaped; arrays are joined
 *                                        (each item escaped unless Raw); null, undefined and false render nothing.
 *                                        Nesting html`` inside html`` is safe (the inner result is Raw).
 *   CaliApp.raw(str) -> Raw              mark trusted markup to be inserted unescaped.
 *   Raw is an object with toString(); assign it straight to innerHTML (el.innerHTML = html`...`) or String(raw).
 *   CaliApp.icon(name, size = 20) -> Raw  inline 24x24 stroke SVG (class "icon", aria-hidden). Names: today skills
 *       library progress settings back close chevron chevron-down plus minus check play pause timer stopwatch info
 *       swap trash more edit alert flame sync search calendar target arrow-up arrow-down undo note download upload
 *       sun moon cloud. An unknown name gives an empty 24x24 svg.
 *   CaliApp.header(title, sub?, right?) -> Raw   the standard tab header (.screen-head): Bebas title, optional
 *       subtitle, optional right-hand markup (escaped unless Raw), plus the gear button on phones.
 *
 * FORMATTING  CaliApp.fmt
 *   date(dateStr, style = 'short')  'short' Mon 7 Dec · 'long' Monday 7 December · 'rel' Today / Yesterday /
 *                                   Tomorrow / 3 days ago (2–6 days), then the short date. The year is added when it
 *                                   is not this year. Invalid input returns ''.
 *   range(range, unit, perSide?)    [10,20],'sec' -> '10–20 s' · [8,8],'reps' -> '8 reps' · [8,12],'reps',true ->
 *                                   '8–12 each side' · [20,30],'min' -> '20–30 min' · [1,1],'reps' -> '1 rep'.
 *                                   A plain number works too. Uses a real en dash.
 *   value(v, unit)                  '12 reps' · '1 rep' · '18 s' · '20 min' · null -> '–'
 *   clock(sec)                      75 -> '1:15' · 5 -> '0:05' · 3725 -> '1:02:05'
 *   sets(sets)                      [5,5] -> '5' · [4,5] -> '4–5' · 3 -> '3'
 *   rir(n)                          2 -> '2' · 4 (or more) -> '4+' · [1,2] -> '1–2' · null -> '–'
 *   ago(ms)                         'just now' · '2 min ago' · '3 h ago' · 'yesterday' · '4 days ago' · short date
 *
 * CATEGORIES  CaliApp.cat(idOrExercise) -> { id, label, color, tint }
 *   Accepts a category id, an exercise id (library or custom) or an exercise object. color / tint are CSS var()
 *   strings (var(--c-push), var(--c-push-d)). Unknown -> { id:'other', label:'Other', color:'var(--t2)', ... }.
 *   In markup prefer the class "cat-<id>" (sets --cat / --cat-d; see styles.css).
 *
 * FIGURES  CaliApp.figure (screens never touch window.CaliFigure directly; it may be missing)
 *   thumb(exerciseId, { size = 48 }) -> Raw   a still from CaliFigure.still(id, { thumb:true }) in a .fig-thumb, or a
 *                                              category-coloured .fig-glyph of the same size when unavailable.
 *   mount(el, exerciseId, opts?) -> controller | null   the animated figure with controls (opts passed through,
 *       defaults { autoplay:true, controls:true }); or a .fig-placeholder ("Illustration coming soon") and null.
 *       Recommended host: <div class="fig-stage"></div>. Controller: play pause toggle setSpeed seek step destroy.
 *   has(exerciseId) -> boolean                 a real figure exists for this id.
 *   cleanup(rootEl) -> number                  destroys every figure mounted inside rootEl (or on it). The shell
 *                                              calls it before re-rendering a screen / page and when a page closes.
 *
 * OVERLAYS
 *   CaliApp.toast(message, { error?, action?: { label, onTap }, ms? })   one at a time; hides after 2.5 s (5 s with
 *       an action such as Undo; ms sets another time). Sits above the tab bar, the rest timer and any open sheet
 *       (z-index 150).
 *   CaliApp.sheet({ title?, sub?, body?, actions?, dismissible = true, onClose?, wide? }) -> handle
 *       body: a markup string / Raw (inserted as markup: escape it yourself), a Node, or function(bodyEl, handle).
 *       actions: [ { label, kind: 'primary' | 'plain' | 'danger', onTap(handle) } ]; onTap returning false (or a
 *       Promise resolving false) keeps the sheet open; buttons are disabled while a returned Promise is pending.
 *       handle = { el (the .sheet dialog element), body (the .sheet-body element), close() }.
 *       Bottom sheet on phones, centred dialog on desktop. Focus moves into it, Tab is trapped, focus is restored on
 *       close. Escape, the backdrop and the X button close it when dismissible (the X shows when it has no actions).
 *       Sheets stack. onClose runs exactly once, however it closed.
 *   CaliApp.confirm({ title, text, ok = 'OK', cancel = 'Cancel', danger? }) -> Promise<boolean>  (dismiss = false)
 *   CaliApp.pick({ title, sub?, options: [ { value, label, sub? } ], value? }) -> Promise<value | null>
 *
 * TIMERS  CaliApp.timer (global, survive tab switches and re-renders, computed from timestamps)
 *   rest(seconds, { label? })   start or restart the rest countdown: a bar docked above the tab bar (bottom of the
 *       main column on desktop) with time left, the label, -15 s, +15 s, Skip. At zero: a short Web Audio beep
 *       (unless settings.restSound === false), a vibration where allowed, a 2 s "Go" state, then it hides.
 *       While it shows, html has class "rest-on" and --dock is 76px, so screens' bottom padding grows.
 *   stopRest()                  hide it now, no beep.
 *   restState() -> { running, remaining (whole seconds), label }
 *   hold({ label, targetSec? }) -> Promise<{ elapsed } | null>   full-screen stopwatch: 3-second "Get set"
 *       countdown, then counts up; a ring fills to the target and it beeps there (sound setting applies). Stop
 *       resolves { elapsed: whole seconds held }; Cancel, Escape, or Stop during the countdown resolve null.
 *       Opening a second hold cancels the first. Keeps the screen awake where supported.
 *
 * SETTINGS AND THEME
 *   CaliApp.settings.open({ section? })   the settings sheet; section 'sync' scrolls to the GitHub part. Sections:
 *       Programme (Home week / Gym week -> plans.active, saved, refresh), Plan start date (settings.startedOn, and
 *       for a weekly programme the weekday its first session falls on -> CaliLogic.setFirstDay, plans saved),
 *       Appearance (Night / Dawn), Rest timer sound (settings.restSound), Sync with GitHub (status, owner / repo /
 *       branch / token form, Save and test, Sync now, Disconnect), Your data (Export JSON, Import with merge or
 *       replace, Reset the active programme), About. Opening it starts CaliStore.pull() (so the rows show what the
 *       other device saved; plans and settings merge piece by piece, and for one and the same piece the later change
 *       wins), and while it is open the programme, start date and weekday rows follow a store 'change'.
 *   CaliApp.theme.get() -> 'night' | 'dawn';  CaliApp.theme.set(name)   localStorage 'calilog_theme', applied as
 *       html[data-theme] (Night removes the attribute), updates meta theme-color, emits 'theme'.
 *   Sync indicator: a thin banner at the top of the main column (phones) / a row at the bottom of the rail
 *       (desktop). Hidden when GitHub is not set up or everything is synced (and during the normal few seconds
 *       before a push). Amber when changes are waiting because you are offline or the last push failed; red when
 *       the GitHub sign-in expired. Tap: retry now, explain offline, or open the sync settings.
 *
 * SHORTCUTS  CaliApp.store (CaliStore) · CaliApp.lib (CaliLib) · CaliApp.logic (CaliLogic) · CaliApp.today()
 *   (CaliStore.today(): local 'YYYY-MM-DD', fresh on every call — never cache it).
 *
 * SHARED HELPERS (cross-screen; every screen uses these instead of its own lookups)
 *   CaliApp.state   a plain object for cross-screen UI state. Keys in use: todayDate ('YYYY-MM-DD' the Today screen
 *       should show; null or absent means today) and todaySessionId (a session id: while it is set and that session's
 *       date is the one asked for, CaliApp.session.find returns it, so "Edit this session" edits the one opened).
 *   CaliApp.showDay(date?, sessionId?)   the only way to send the user to Today for a date (null = today): sets both
 *       state keys, marks Today for a re-render and switches to it. Today's own date controls clear the session id.
 *   CaliApp.exercise(id) -> Exercise-like | null
 *       The library exercise, or a custom exercise from CaliStore.custom() expanded to the same shape: kind 'work',
 *       level 1, empty arrays for equipment / muscles / setup / cues / mistakes / paths / alt, summary and practice '',
 *       prev / next / nextWhen / safety / goal / goalPhase null, category (custom.category or 'other'), unit 'sec' or
 *       'reps', perSide, dosage { sets:[3,3], range (reps [8,12] or sec [20,30]), restSec:[60,90], rir:[1,3],
 *       perWeek:[1,3] } and custom: true. null for an unknown id. (A library id always wins over a custom one.)
 *   CaliApp.exercises({ includeCustom = true } = {}) -> array of those objects: library order, then custom by name.
 *   CaliApp.slotTag() -> string   a fresh short tag (six lower-case letters and digits) for CaliLogic.addItem's
 *       opts.tag. Pass one with EVERY exercise a screen adds to the plan: it is what keeps the slot apart from one
 *       that the user's other device adds to the same day before the two have synced (see addItem in js/logic.js).
 *   CaliApp.session   the one place that decides which logged session belongs to a date. It always re-reads
 *       CaliStore (sessions(), get(), data.plans), never a record held from before, so it is safe after a store
 *       'change' event. The returned records are the live store objects: change them, then call save(session).
 *     find(dateStr) -> Session | null
 *         day = CaliLogic.dayFor(plans, dateStr).day. If the day has items: the most recently updated live session
 *         on that date with dayId === day.id. If it has none (a rest day, or no plan day): the most recently updated
 *         live session on that date with dayId null. That is the whole rule while the plan's week stays where it
 *         is. A weekly programme's week can be moved (CaliLogic.setFirstDay), on this device or on another one, and
 *         the day planned for a date is then a different one. So when the match is missing or has nothing in it
 *         (CaliLogic.isEmpty), a session that this programme, or no plan day, already has on the date stays the
 *         date's session: the most recently updated one with something in it, else the match, else the most
 *         recently updated one of them that holds an exercise. Neither logged sets nor numbers entered and not
 *         ticked yet leave Today that way, and no tick starts a second session; Today offers the session the plan
 *         now has ("Start that session", which opens it through todaySessionId until something is logged in it).
 *         A session of the other programme stays out, so switching programme still gives today a session of its
 *         own. If still nothing
 *         matched and the date is before today: the most recently updated live session on that date whatever its
 *         dayId (history stays reachable after the programme was switched). For today and future dates an unfinished
 *         plan session that follows the day now planned is first brought in step with the plan through
 *         CaliLogic.syncSession and saved when that changed it. An invalid date gives null.
 *     ensure(dateStr) -> Session   find(); if none, creates one (CaliLogic.newSession for a day with items,
 *         blankSession otherwise; id CaliStore.uid('s'), now Date.now()), saves it and returns it. Throws on an
 *         invalid date.
 *     save(session) -> session   CaliStore.upsert('sessions', session), then, when settings.startedOn is null, sets it
 *         to the earliest live session date and saves settings with { stamp: false } ("week 1" starts with the first
 *         logged session; a date filled in like this never replaces one that was typed on another device).
 *         Returns the live record.
 *     remove(id) -> restore()   CaliStore.remove('sessions', id); the returned function puts the original record back
 *         (for an Undo toast) through save() and returns it (null when the id was unknown).
 *   CaliCharts (js/charts.js) is a separate global used by Progress and the exercise detail; see its header.
 *
 * BOOT  CaliApp.boot() -> Promise   (once) applies the theme, awaits CaliStore.init(), CaliLogic.ensurePlans
 *   (saves 'plans' with { stamp: false } when it changed something: seeding defaults is not an edit and must never
 *   look newer than the user's synced programmes; real edits such as a programme switch or a reset stamp normally),
 *   builds the layout, routes to the hash (default #/today),
 *   subscribes to CaliStore 'change' (refresh) and 'sync' (indicator), checks for a date change every minute and
 *   when the page becomes visible, and registers sw.js and the manifest when served over http(s) (both are skipped
 *   on file://, where browsers block them).
 *   A newer version of the app waits until the app is reopened; registerWorker shows a "new version is ready"
 *   notice with Reload, and Settings > About shows the version and a "Check for updates" button (see `update`).
 *
 * DOM the shell owns (do not restyle from screen CSS): #app.app > .app-rail, .app-main (.sync-banner, .screens >
 *   .screen[data-screen] > .screen-body, .restbar), .app-detail (.detail-empty, .detail-page...), .tabbar;
 *   #overlays (.toast-root, .sheet-layer..., .hold). Shell buttons use data-shell="tab|settings|back|close|sync|reload".
 *
 * HOW TO CHECK (no Node test; drive it in a real browser)
 *   node tools/browser.js index.html --strict --shot out.png
 *   Add --w 1280 --h 800 for desktop, --ls calilog_theme=dawn for Dawn, --hash library/exercise/tuck-l-sit for a
 *   deep link, --eval file.js to script it.
 *   The shell's end-to-end check is kept in tools/check-shell.js (navigation, detail stack, formatting, icons, actions,
 *   error isolation, the shared helpers above). Run it at 390 x 844 and at --w 1280 --h 800:
 *   node tools/browser.js index.html --strict --eval tools/check-shell.js
 *   It prints one JSON line { pass, total, fails, results } and needs the real screens (it opens library and skills rows),
 *   so run it when the screen files are in place. Pure logic: node tools/test-logic.js.
 */
(function () {
  'use strict';

  const w = window;
  const doc = document;
  const TABS = [
    { id: 'today', label: 'Today', icon: 'today' },
    { id: 'skills', label: 'Skills', icon: 'skills' },
    { id: 'library', label: 'Library', icon: 'library' },
    { id: 'progress', label: 'Progress', icon: 'progress' }
  ];
  const TAB_IDS = TABS.map(t => t.id);
  const DESKTOP_MQ = '(min-width: 960px)';
  const THEME_KEY = 'calilog_theme';
  const THEME_COLOR = { night: '#06070d', dawn: '#faf6f0' };
  const DASH = '\u2013';

  const S = () => w.CaliStore;
  const L = () => w.CaliLib;
  const G = () => w.CaliLogic;

  /* ============================================================== events */
  const listeners = {};
  function on(ev, fn) { if (typeof fn === 'function') (listeners[ev] = listeners[ev] || []).push(fn); }
  function off(ev, fn) { const a = listeners[ev]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  function emit(ev, data) {
    (listeners[ev] || []).slice().forEach(fn => {
      try { fn(data); } catch (e) { console.error('[CaliLog] "' + ev + '" listener failed', e); }
    });
  }

  /* ============================================================== escaping and templates */
  function Raw(s) { this.__html = s; }
  Raw.prototype.toString = function () { return this.__html; };
  function raw(s) { return s instanceof Raw ? s : new Raw(s == null ? '' : String(s)); }
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC[c]); }
  function piece(v) {
    if (v == null || v === false) return '';
    if (v instanceof Raw) return v.__html;
    if (Array.isArray(v)) return v.map(piece).join('');
    return esc(v);
  }
  function html(strings) {
    let out = strings[0];
    for (let i = 1; i < arguments.length; i++) out += piece(arguments[i]) + strings[i];
    return new Raw(out);
  }

  /* ============================================================== icons */
  function gearPath() {
    const n = 8, rO = 10, rI = 7.4, cx = 12, cy = 12, pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      [[-0.25, rI], [-0.15, rO], [0.15, rO], [0.25, rI]].forEach(p => {
        pts.push((cx + Math.cos(a + p[0]) * p[1]).toFixed(2) + ' ' + (cy + Math.sin(a + p[0]) * p[1]).toFixed(2));
      });
    }
    return '<path d="M' + pts.join('L') + 'Z"/><circle cx="12" cy="12" r="3.2"/>';
  }
  const F = 'fill="currentColor" stroke="none"';
  const ICONS = {
    today: '<rect x="3.5" y="4.5" width="17" height="16" rx="3"/><path d="M3.5 9.5h17M8 2.8v3.4M16 2.8v3.4"/><circle cx="12" cy="15" r="1.9" ' + F + '/>',
    calendar: '<rect x="3.5" y="4.5" width="17" height="16" rx="3"/><path d="M3.5 9.5h17M8 2.8v3.4M16 2.8v3.4M7.5 13.5h2M11 13.5h2M14.5 13.5h2M7.5 17h2M11 17h2"/>',
    skills: '<path d="M3.5 20.5h4.5v-5h4.5v-5H17v-5h3.5"/><circle cx="20" cy="3.6" r="0.4" ' + F + '/>',
    library: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
    progress: '<path d="M3.5 20.5h17"/><path d="M5.5 16l4.5-5.5 3.5 3 5.5-7"/><path d="M15.5 6.5h3.5V10"/>',
    settings: gearPath(),
    back: '<path d="M15 5l-7 7 7 7"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    chevron: '<path d="M9.5 5.5L16 12l-6.5 6.5"/>',
    'chevron-down': '<path d="M5.5 9.5L12 16l6.5-6.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    check: '<path d="M4.5 12.5l5 5 10-10.5"/>',
    play: '<path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11.4-7.2a.8.8 0 0 0 0-1.4L8.7 4.1a.8.8 0 0 0-1.2.7z" ' + F + '/>',
    pause: '<rect x="6" y="4.5" width="4" height="15" rx="1.2" ' + F + '/><rect x="14" y="4.5" width="4" height="15" rx="1.2" ' + F + '/>',
    timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.5M9.5 2.8h5M18.5 6.5l1.3-1.3"/>',
    stopwatch: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5l3-3M10 2.8h4M12 2.8V6"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r="1.1" ' + F + '/>',
    swap: '<path d="M7.5 3.5L4 7l3.5 3.5M4 7h13.5M16.5 13.5L20 17l-3.5 3.5M20 17H6.5"/>',
    trash: '<path d="M4 6.5h16M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5M10 10.5v6M14 10.5v6"/>',
    more: '<circle cx="5.5" cy="12" r="1.7" ' + F + '/><circle cx="12" cy="12" r="1.7" ' + F + '/><circle cx="18.5" cy="12" r="1.7" ' + F + '/>',
    edit: '<path d="M4 20h4.2L19.3 8.9a2 2 0 0 0 0-2.8l-1.4-1.4a2 2 0 0 0-2.8 0L4 15.8z"/><path d="M13.5 6.5l4 4"/>',
    alert: '<path d="M10.3 4.3L2.9 17.5A2 2 0 0 0 4.6 20.5h14.8a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17.2" r="1.1" ' + F + '/>',
    flame: '<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.1 0-3.3 2.3-5.4 3.6-8.9 1.9 1.3 3 3.1 3 5 1.1-.7 1.8-1.9 2-3.2 2.4 2 4.4 4.5 4.4 7.1 0 3.5-2.6 6.1-6.5 6.1z"/>',
    sync: '<path d="M19.5 10.5A7.5 7.5 0 0 0 6 6.8L4.5 8.5"/><path d="M4.5 4.5v4h4"/><path d="M4.5 13.5A7.5 7.5 0 0 0 18 17.2l1.5-1.7"/><path d="M19.5 19.5v-4h-4"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.6" ' + F + '/>',
    'arrow-up': '<path d="M12 19.5v-15M6 10.5l6-6 6 6"/>',
    'arrow-down': '<path d="M12 4.5v15M6 13.5l6 6 6-6"/>',
    undo: '<path d="M9 14.5L4 9.5l5-5"/><path d="M4 9.5h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    note: '<path d="M6 3.5h8.5l4 4v13H6z"/><path d="M14 3.5V8h4.5M9 12.5h6.5M9 16h4.5"/>',
    download: '<path d="M12 3.5v12M7 10.5l5 5 5-5M4.5 20.5h15"/>',
    upload: '<path d="M12 15.5v-12M7 8.5l5-5 5 5M4.5 20.5h15"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
    moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>',
    cloud: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.5 3.8 3.8 0 0 1-.4 7.5z"/>'
  };
  function icon(name, size) {
    const s = Math.max(8, Math.min(96, Number(size) || 20));
    return raw('<svg class="icon icon-' + esc(name) + '" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      (ICONS[name] || '') + '</svg>');
  }

  /* category glyphs: tiny stick figures used when no figure still exists */
  const GLYPHS = {
    skill: '<path d="M4 21.5h16"/><path d="M12 14.2V8.2M12 8.2l-1.4-5.4M12 8.2l1.4-5.4"/><path d="M12 14.2l-3.3 7.3M12 14.2l3.3 7.3"/><circle cx="12" cy="17.6" r="1.9" fill="currentColor" stroke="none"/>',
    push: '<path d="M2.5 20.5h19"/><path d="M4 18.5l12.5-5.2"/><path d="M16.5 13.3l.6 7.2"/><circle cx="19.2" cy="11.8" r="1.9" fill="currentColor" stroke="none"/>',
    pull: '<path d="M4 3h16"/><path d="M9 3l3 6.5M15 3l-3 6.5"/><path d="M12 9.5v6.5M12 16l-1.8 5.5M12 16l1.8 5.5"/><circle cx="12" cy="6.8" r="1.8" fill="currentColor" stroke="none"/>',
    legs: '<path d="M3 21.5h18"/><path d="M9.5 7.5l1.8 6M11.3 13.5h6M17.3 13.5l-1.6 7.5M10 9.5h7"/><circle cx="8.9" cy="4.8" r="1.9" fill="currentColor" stroke="none"/>',
    core: '<path d="M3 20.5h18"/><path d="M9 6.5v9h11"/><path d="M9 7.5l-2 12.5"/><circle cx="9" cy="3.9" r="1.9" fill="currentColor" stroke="none"/>',
    mobility: '<path d="M12 6.8v7.4M12 8.5L7.5 3.5M12 8.5l4.5-5M12 14.2l-5 6.8M12 14.2l5 6.8"/><circle cx="12" cy="4.6" r="1.8" fill="currentColor" stroke="none"/>',
    other: '<circle cx="12" cy="6" r="2" fill="currentColor" stroke="none"/><path d="M12 8.5v7M12 10.5l-4 3M12 10.5l4 3M12 15.5l-3 5.5M12 15.5l3 5.5"/>'
  };
  function glyphSvg(catId) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      (GLYPHS[catId] || GLYPHS.other) + '</svg>';
  }

  /* ============================================================== dates and formatting */
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function localToday() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function today() {
    try { const st = S(); if (st && typeof st.today === 'function') return st.today(); } catch (e) { /* fall through */ }
    return localToday();
  }
  function parts(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const dt = new Date(y, mo - 1, d);
    if (dt.getMonth() !== mo - 1) return null;
    return { y, mo, d, dt, day: Date.UTC(y, mo - 1, d) / 864e5 };
  }
  function num(n) {
    if (n == null || n === '') return '';
    const x = Number(n);
    if (!isFinite(x)) return String(n);
    return Number.isInteger(x) ? String(x) : String(Math.round(x * 10) / 10);
  }
  function span(r) {
    if (Array.isArray(r)) {
      const a = r[0], b = r.length > 1 ? r[1] : r[0];
      if (b == null || Number(a) === Number(b)) return num(a);
      return num(a) + DASH + num(b);
    }
    return num(r);
  }
  const fmt = {
    date(s, style) {
      const p = parts(s);
      if (!p) return '';
      const t = parts(today());
      const yr = t && t.y !== p.y ? ' ' + p.y : '';
      const short = DAYS[p.dt.getDay()].slice(0, 3) + ' ' + p.d + ' ' + MONTHS[p.mo - 1].slice(0, 3) + yr;
      if (style === 'long') return DAYS[p.dt.getDay()] + ' ' + p.d + ' ' + MONTHS[p.mo - 1] + yr;
      if (style === 'rel' && t) {
        const diff = p.day - t.day;
        if (diff === 0) return 'Today';
        if (diff === -1) return 'Yesterday';
        if (diff === 1) return 'Tomorrow';
        if (diff < -1 && diff > -7) return (-diff) + ' days ago';
      }
      return short;
    },
    range(r, unit, perSide) {
      const t = span(r);
      if (t === '') return '';
      const single = !Array.isArray(r) || r.length < 2 || Number(r[0]) === Number(r[1]);
      const val = Array.isArray(r) ? Number(r[0]) : Number(r);
      if (unit === 'sec') return t + ' s' + (perSide ? ' each side' : '');
      if (unit === 'min') return t + ' min' + (perSide ? ' each side' : '');
      if (perSide) return t + ' each side';
      return t + (single && val === 1 ? ' rep' : ' reps');
    },
    value(v, unit) {
      if (v == null || v === '' || !isFinite(Number(v))) return DASH;
      const t = num(v);
      if (unit === 'sec') return t + ' s';
      if (unit === 'min') return t + ' min';
      return t + (Number(v) === 1 ? ' rep' : ' reps');
    },
    clock(sec) {
      let s = Math.max(0, Math.round(Number(sec) || 0));
      const h = Math.floor(s / 3600); s -= h * 3600;
      const m = Math.floor(s / 60); s -= m * 60;
      return h ? h + ':' + pad2(m) + ':' + pad2(s) : m + ':' + pad2(s);
    },
    sets(sets) { return span(sets); },
    rir(n) {
      if (Array.isArray(n)) {
        const a = n[0], b = n.length > 1 ? n[1] : n[0];
        if (a == null) return DASH;
        if (b == null || Number(a) === Number(b) || (a >= 4 && b >= 4)) return fmt.rir(a);
        return fmt.rir(a) + DASH + fmt.rir(b);
      }
      if (n == null || n === '' || !isFinite(Number(n))) return DASH;
      return Number(n) >= 4 ? '4+' : num(n);
    },
    ago(ms) {
      if (!ms) return '';
      const d = Date.now() - ms;
      if (d < 45e3) return 'just now';
      if (d < 3600e3) return Math.max(1, Math.round(d / 60e3)) + ' min ago';
      const then = new Date(ms);
      const s = then.getFullYear() + '-' + pad2(then.getMonth() + 1) + '-' + pad2(then.getDate());
      if (s === today()) return Math.round(d / 3600e3) + ' h ago';
      const r = fmt.date(s, 'rel');
      return r === 'Yesterday' ? 'yesterday' : r;
    }
  };

  /* ============================================================== categories */
  function cat(x) {
    const lib = L() || {};
    const cats = lib.CATEGORIES || [];
    let id = null;
    if (x && typeof x === 'object') id = x.category;
    else if (typeof x === 'string') {
      if (cats.some(c => c.id === x)) id = x;
      else {
        let ex = null;
        try { ex = (lib.exercise && lib.exercise(x)) || (S() && S().get && S().get('custom', x)); } catch (e) { ex = null; }
        id = ex && ex.category;
      }
    }
    const c = cats.find(k => k.id === id);
    if (!c) return { id: 'other', label: 'Other', color: 'var(--t2)', tint: 'var(--rest-d)' };
    return { id: c.id, label: c.label, color: 'var(--c-' + c.id + ')', tint: 'var(--c-' + c.id + '-d)' };
  }

  /* ============================================================== figures */
  const mounted = []; /* { host, ctrl } */
  function figHas(id) {
    const Fg = w.CaliFigure;
    try { return !!(Fg && typeof Fg.has === 'function' && Fg.has(id)); } catch (e) { return false; }
  }
  function figSize(opts) { return Math.max(16, Math.min(480, Math.round(Number(opts && opts.size) || 48))); }
  const figure = {
    has: figHas,
    thumb(id, opts) {
      const size = figSize(opts);
      if (figHas(id) && typeof w.CaliFigure.still === 'function') {
        try {
          const svg = w.CaliFigure.still(id, { thumb: true });
          if (typeof svg === 'string' && svg) return raw('<span class="fig-thumb" style="--size:' + size + 'px" aria-hidden="true">' + svg + '</span>');
        } catch (e) { console.warn('[CaliLog] figure still failed for ' + id, e); }
      }
      const c = cat(id);
      return raw('<span class="fig-glyph cat-' + esc(c.id) + '" style="--size:' + size + 'px" aria-hidden="true">' + glyphSvg(c.id) + '</span>');
    },
    mount(el, id, opts) {
      if (!el) return null;
      figure.cleanup(el);
      if (figHas(id) && typeof w.CaliFigure.mount === 'function') {
        try {
          const ctrl = w.CaliFigure.mount(el, id, Object.assign({ autoplay: true, controls: true }, opts || {}));
          if (ctrl) { mounted.push({ host: el, ctrl }); return ctrl; }
        } catch (e) { console.error('[CaliLog] figure failed for ' + id, e); }
      }
      const c = cat(id);
      el.innerHTML = '<div class="fig-placeholder"><span class="fig-glyph cat-' + esc(c.id) + '" aria-hidden="true">' + glyphSvg(c.id) +
        '</span><span>Illustration coming soon</span></div>';
      return null;
    },
    cleanup(root) {
      let n = 0;
      for (let i = mounted.length - 1; i >= 0; i--) {
        const m = mounted[i];
        if (!m.host.isConnected || (root && (root === m.host || root.contains(m.host)))) {
          mounted.splice(i, 1);
          try { if (m.ctrl && typeof m.ctrl.destroy === 'function') m.ctrl.destroy(); } catch (e) { console.warn('[CaliLog] figure destroy failed', e); }
          n++;
        }
      }
      return n;
    }
  };

  /* ============================================================== theme */
  function readTheme() {
    try { return localStorage.getItem(THEME_KEY) === 'dawn' ? 'dawn' : 'night'; } catch (e) { return 'night'; }
  }
  function applyTheme(t) {
    const root = doc.documentElement;
    if (t === 'dawn') root.setAttribute('data-theme', 'dawn'); else root.removeAttribute('data-theme');
    const meta = doc.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_COLOR[t]);
  }
  const theme = {
    get: readTheme,
    set(t) {
      t = t === 'dawn' ? 'dawn' : 'night';
      try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* in-memory only */ }
      applyTheme(t);
      emit('theme', t);
    }
  };
  applyTheme(readTheme());

  /* ============================================================== state */
  const st = {
    booted: false, built: false, isDesktop: false,
    tab: 'today', stack: [], key: '',
    histIdx: 0, hist: {},
    screens: {}, views: {},
    rendered: {}, dirty: {}, renderDay: {}, scroll: {},
    lastToday: '', bannerShown: false
  };
  const ui = {}; /* element refs */
  let pages = []; /* detail pages: { view, id, el, body, scroller, titleEl, backBtn, rendered, dirty, scroll } */
  const sheets = [];
  const reduceMotion = () => !!(w.matchMedia && w.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function ctx() { return { route: route(), isDesktop: st.isDesktop, today: today() }; }

  /* ============================================================== registration */
  function registerScreen(tab, def) {
    if (TAB_IDS.indexOf(tab) < 0) { console.warn('[CaliLog] unknown tab ' + tab); return; }
    st.screens[tab] = def || {};
    st.dirty[tab] = true;
    if (st.built) refresh();
  }
  function registerView(view, def) {
    st.views[view] = def || {};
    if (st.built) refresh('detail');
  }

  /* ============================================================== routing */
  function dec(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }
  function parseHash(h) {
    const p = String(h || '').replace(/^#\/?/, '').split('/').filter(x => x !== '');
    const tab = dec(p[0] || '');
    if (TAB_IDS.indexOf(tab) < 0) return { tab: 'today', stack: [], bad: true };
    const stack = [];
    for (let i = 1; i < p.length; i += 2) stack.push({ view: dec(p[i]), id: p[i + 1] != null ? dec(p[i + 1]) : '' });
    return { tab, stack, bad: false };
  }
  function hashOf(r) {
    return '#/' + r.tab + r.stack.map(s => '/' + encodeURIComponent(s.view) + '/' + encodeURIComponent(s.id)).join('');
  }
  function route() { return { tab: st.tab, stack: st.stack.map(s => ({ view: s.view, id: s.id })) }; }

  function navigate(r, mode) {
    const h = hashOf(r);
    try {
      if (mode === 'replace') history.replaceState({ caliIdx: st.histIdx }, '', h);
      else {
        if (h === location.hash) return;
        st.histIdx++;
        history.pushState({ caliIdx: st.histIdx }, '', h);
      }
      st.hist[st.histIdx] = h;
    } catch (e) {
      location.hash = h; /* hashchange will apply it */
      return;
    }
    applyRoute();
  }
  function onHistory() {
    const hs = history.state;
    if (hs && typeof hs.caliIdx === 'number') st.histIdx = hs.caliIdx;
    else {
      st.histIdx++;
      try { history.replaceState({ caliIdx: st.histIdx }, '', location.hash); } catch (e) { /* ignore */ }
    }
    st.hist[st.histIdx] = location.hash;
    applyRoute();
  }
  function applyRoute() {
    let r = parseHash(location.hash);
    if (r.bad || !location.hash) {
      r = { tab: 'today', stack: [] };
      try { history.replaceState({ caliIdx: st.histIdx }, '', hashOf(r)); } catch (e) { /* ignore */ }
      st.hist[st.histIdx] = hashOf(r);
    }
    const key = hashOf(r);
    if (key === st.key) return;
    const prevTab = st.key ? st.tab : null;
    st.key = key;
    st.tab = r.tab;
    st.stack = r.stack;
    showTab(prevTab);
    syncDetail();
    updateNav();
    emit('route', route());
  }
  function go(tab) {
    if (TAB_IDS.indexOf(tab) < 0) tab = 'today';
    navigate({ tab, stack: [] }, 'push');
  }
  function open(view, id) {
    navigate({ tab: st.tab, stack: st.stack.concat([{ view: String(view), id: id == null ? '' : String(id) }]) }, 'push');
  }
  function replace(view, id) {
    if (!st.stack.length) return open(view, id);
    navigate({ tab: st.tab, stack: st.stack.slice(0, -1).concat([{ view: String(view), id: id == null ? '' : String(id) }]) }, 'replace');
  }
  function back() {
    if (!st.stack.length) return;
    const parent = { tab: st.tab, stack: st.stack.slice(0, -1) };
    if (st.histIdx > 0 && st.hist[st.histIdx - 1] === hashOf(parent)) history.back();
    else navigate(parent, 'replace');
  }
  function closeDetail() {
    const n = st.stack.length;
    if (!n) return;
    let ours = st.histIdx - n >= 0;
    for (let k = 1; ours && k <= n; k++) {
      if (st.hist[st.histIdx - k] !== hashOf({ tab: st.tab, stack: st.stack.slice(0, n - k) })) ours = false;
    }
    if (ours) history.go(-n);
    else navigate({ tab: st.tab, stack: [] }, 'replace');
  }

  /* ============================================================== layout */
  function buildLayout() {
    let root = doc.getElementById('app');
    if (!root) { root = doc.createElement('div'); root.id = 'app'; doc.body.appendChild(root); }
    root.className = 'app';
    root.innerHTML = String(html`
<nav class="app-rail" aria-label="Main">
  <div class="rail-brand"><span class="rail-mark">${raw(glyphSvg('core').replace('<svg ', '<svg width="20" height="20" '))}</span><span>Cali<span class="accent">Log</span></span></div>
  <div class="rail-nav">${TABS.map(t => html`<button type="button" class="rail-tab" data-shell="tab" data-tab="${t.id}">${icon(t.icon, 22)}<span>${t.label}</span></button>`)}</div>
  <div class="rail-foot">
    <button type="button" class="rail-sync" data-shell="sync" hidden>${icon('sync', 18)}<span class="rail-sync-text"></span></button>
    <button type="button" class="rail-tab" data-shell="settings">${icon('settings', 22)}<span>Settings</span></button>
  </div>
</nav>
<main class="app-main">
  <button type="button" class="sync-banner" data-shell="sync" hidden>${icon('sync', 16)}<span class="sync-banner-text"></span><span class="sync-banner-act"></span></button>
  <div class="screens">${TABS.map(t => html`<section class="screen" data-screen="${t.id}" aria-label="${t.label}" hidden><div class="screen-body"></div></section>`)}</div>
  <div class="restbar" role="timer" aria-live="off" hidden>
    <div class="restbar-time">0:00</div>
    <div class="restbar-info"><span class="restbar-kicker">Rest</span><span class="restbar-label"></span></div>
    <button type="button" class="restbar-btn" data-rest="minus" aria-label="15 seconds less">${DASH}15</button>
    <button type="button" class="restbar-btn" data-rest="plus" aria-label="15 seconds more">+15</button>
    <button type="button" class="restbar-btn is-skip" data-rest="skip">Skip</button>
    <div class="restbar-track"><div class="restbar-fill"></div></div>
  </div>
</main>
<aside class="app-detail is-empty" aria-label="Details"><div class="detail-empty"></div></aside>
<nav class="tabbar" aria-label="Main">${TABS.map(t => html`<button type="button" class="tab" data-shell="tab" data-tab="${t.id}"><span class="tab-icon">${icon(t.icon, 22)}</span><span>${t.label}</span></button>`)}</nav>`);

    let ov = doc.getElementById('overlays');
    if (!ov) { ov = doc.createElement('div'); ov.id = 'overlays'; doc.body.appendChild(ov); }
    ov.innerHTML = '<div class="toast-root" aria-live="polite"></div>';

    ui.root = root;
    ui.overlays = ov;
    ui.toastRoot = ov.firstChild;
    ui.main = root.querySelector('.app-main');
    ui.screensWrap = root.querySelector('.screens');
    ui.banner = root.querySelector('.sync-banner');
    ui.railSync = root.querySelector('.rail-sync');
    ui.detail = root.querySelector('.app-detail');
    ui.empty = root.querySelector('.detail-empty');
    ui.rest = root.querySelector('.restbar');
    ui.screens = {};
    TABS.forEach(t => {
      const sec = root.querySelector('.screen[data-screen="' + t.id + '"]');
      ui.screens[t.id] = { sec, body: sec.firstElementChild };
    });
    st.built = true;
  }

  function updateNav() {
    ui.root.querySelectorAll('[data-shell="tab"]').forEach(b => {
      const on = b.getAttribute('data-tab') === st.tab;
      b.classList.toggle('is-active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    const top = pages[pages.length - 1];
    const tabLabel = (TABS.find(t => t.id === st.tab) || TABS[0]).label;
    doc.title = (top && top.titleEl.textContent ? top.titleEl.textContent + ' \u00b7 ' : (tabLabel + ' \u00b7 ')) + 'CaliLog';
  }

  /* ----- tab screens */
  function showTab(prevTab) {
    const tab = st.tab;
    if (prevTab && prevTab !== tab) {
      const prev = ui.screens[prevTab];
      st.scroll[prevTab] = prev.sec.scrollTop;
      prev.sec.hidden = true;
      const def = st.screens[prevTab];
      if (def && typeof def.onHide === 'function') { try { def.onHide(); } catch (e) { console.error('[CaliLog] onHide failed for ' + prevTab, e); } }
    }
    if (prevTab === tab) return;
    const cur = ui.screens[tab];
    cur.sec.hidden = false;
    if (!st.rendered[tab] || st.dirty[tab] || st.renderDay[tab] !== today()) renderScreen(tab);
    cur.sec.scrollTop = st.scroll[tab] || 0;
    if (prevTab && !reduceMotion()) {
      cur.sec.classList.remove('is-entering');
      void cur.sec.offsetWidth;
      cur.sec.classList.add('is-entering');
      setTimeout(() => cur.sec.classList.remove('is-entering'), 260);
    }
    const def = st.screens[tab];
    if (def && typeof def.onShow === 'function') { try { def.onShow(ctx()); } catch (e) { console.error('[CaliLog] onShow failed for ' + tab, e); } }
  }
  function errorCard(title, err) {
    return html`<div class="card error-card stack">
      <div class="row">${icon('alert', 22)}<div class="card-heading">${title}</div></div>
      <p class="muted">The rest of the app still works. Reload the page to try again; your log is safe on this device.</p>
      <pre>${String((err && err.message) || err || 'Unknown error')}</pre>
      <div><button type="button" class="btn btn-secondary btn-sm" data-shell="reload">Reload</button></div>
    </div>`;
  }
  function renderScreen(tab) {
    const s = ui.screens[tab];
    const def = st.screens[tab];
    const label = (TABS.find(t => t.id === tab) || {}).label || tab;
    const keep = s.sec.scrollTop;
    figure.cleanup(s.body);
    const c = ctx();
    try {
      if (def && typeof def.render === 'function') def.render(s.body, c);
      else s.body.innerHTML = String(html`${header(label)}<div class="empty"><div class="empty-icon">${icon('info', 26)}</div><p class="empty-title">Nothing here yet</p></div>`);
    } catch (e) {
      console.error('[CaliLog] screen "' + tab + '" failed to render', e);
      s.body.innerHTML = String(html`${header(label)}${errorCard('This screen could not be shown', e)}`);
    }
    st.rendered[tab] = true;
    st.dirty[tab] = false;
    st.renderDay[tab] = c.today;
    if (!s.sec.hidden) s.sec.scrollTop = keep;
  }

  /* ----- detail stack */
  function createPage(entry) {
    const el = doc.createElement('section');
    el.className = 'detail-page';
    el.setAttribute('aria-label', 'Detail');
    el.innerHTML = String(html`<header class="detail-head">
  <button type="button" class="icon-btn" data-shell="back" aria-label="Back">${icon('back', 24)}</button>
  <h2 class="detail-title" tabindex="-1"></h2>
  <button type="button" class="icon-btn only-desktop" data-shell="close" aria-label="Close">${icon('close', 22)}</button>
</header><div class="detail-scroll"><div class="detail-body"></div></div>`);
    ui.detail.appendChild(el);
    return {
      view: entry.view, id: entry.id, el,
      titleEl: el.querySelector('.detail-title'), backBtn: el.querySelector('[data-shell="back"]'),
      scroller: el.querySelector('.detail-scroll'), body: el.querySelector('.detail-body'),
      rendered: false, dirty: false, scroll: 0
    };
  }
  function destroyPage(p) {
    figure.cleanup(p.el);
    const def = st.views[p.view];
    if (p.rendered && def && typeof def.onClose === 'function') { try { def.onClose(); } catch (e) { console.error('[CaliLog] onClose failed for ' + p.view, e); } }
    p.el.remove();
  }
  function renderPage(p) {
    const def = st.views[p.view];
    const keep = p.scroller.scrollTop;
    figure.cleanup(p.body);
    let title = 'Not found';
    if (def) {
      try { title = typeof def.title === 'function' ? String(def.title(p.id) || '') : ''; } catch (e) { console.error('[CaliLog] title failed for ' + p.view, e); title = ''; }
      try {
        if (typeof def.render === 'function') def.render(p.body, p.id, ctx());
      } catch (e) {
        console.error('[CaliLog] view "' + p.view + '" failed to render', e);
        p.body.innerHTML = String(errorCard('This page could not be shown', e));
      }
    } else {
      p.body.innerHTML = String(html`<div class="empty"><div class="empty-icon">${icon('info', 26)}</div><p class="empty-title">This page is not available</p><p class="empty-text">The link may be out of date.</p></div>`);
    }
    p.titleEl.textContent = title;
    p.rendered = true;
    p.dirty = false;
    p.scroller.scrollTop = keep;
  }
  function updateHeads() {
    pages.forEach((p, i) => { p.backBtn.hidden = st.isDesktop && i === 0; });
  }
  function syncDetail() {
    const stack = st.stack;
    const prevTop = pages[pages.length - 1];
    let keep = 0;
    while (keep < pages.length && keep < stack.length && pages[keep].view === stack[keep].view && pages[keep].id === stack[keep].id) keep++;
    for (let i = pages.length - 1; i >= keep; i--) destroyPage(pages[i]);
    pages = pages.slice(0, keep);
    const added = keep < stack.length;
    for (let i = keep; i < stack.length; i++) pages.push(createPage(stack[i]));
    const top = pages[pages.length - 1];
    if (prevTop && prevTop !== top && prevTop.el.isConnected) prevTop.scroll = prevTop.scroller.scrollTop;
    pages.forEach(p => { p.el.hidden = p !== top; });
    if (top) {
      if (!top.rendered || top.dirty) renderPage(top);
      top.scroller.scrollTop = top.scroll || 0;
      if (added && !reduceMotion()) {
        top.el.classList.add('is-entering');
        setTimeout(() => top.el.classList.remove('is-entering'), 300);
      }
      if (added) { try { top.titleEl.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    }
    ui.detail.classList.toggle('is-empty', !top);
    doc.documentElement.classList.toggle('detail-on', !!top);
    ui.empty.hidden = !!top;
    if (!top) renderEmpty();
    updateHeads();
    ui.screensWrap.inert = !!top && !st.isDesktop;
  }
  function renderEmpty() {
    figure.cleanup(ui.empty);
    if (!st.isDesktop) { ui.empty.innerHTML = ''; return; }
    const def = st.screens[st.tab];
    if (def && typeof def.emptyDetail === 'function') {
      try { ui.empty.innerHTML = ''; def.emptyDetail(ui.empty); return; } catch (e) { console.error('[CaliLog] emptyDetail failed for ' + st.tab, e); }
    }
    ui.empty.innerHTML = String(html`<div class="detail-empty-default">${icon('info', 30)}<p>Pick something on the left to see it here.</p></div>`);
  }

  /* ----- refresh */
  const pend = { screen: false, detail: false, raf: 0 };
  function refresh(scope) {
    if (!scope || scope === 'screen') pend.screen = true;
    if (!scope || scope === 'detail') pend.detail = true;
    if (pend.raf) return;
    const run = () => { pend.raf = 0; flushRefresh(); };
    pend.raf = (w.requestAnimationFrame ? w.requestAnimationFrame(run) : setTimeout(run, 16)) || 1;
  }
  function flushRefresh() {
    const s = pend.screen, d = pend.detail;
    pend.screen = pend.detail = false;
    if (!st.built || !st.key) return;
    st.lastToday = today();
    if (s) {
      TAB_IDS.forEach(t => { if (t !== st.tab) st.dirty[t] = true; });
      renderScreen(st.tab);
    }
    if (d) {
      const top = pages[pages.length - 1];
      pages.forEach(p => { if (p !== top) p.dirty = true; });
      if (top) renderPage(top); else renderEmpty();
      updateNav();
    }
  }

  /* ============================================================== actions (event delegation) */
  const actionMap = new WeakMap();
  function actions(el, handlers) {
    if (!el) return;
    const had = actionMap.has(el);
    actionMap.set(el, handlers || {});
    if (had) return;
    el.addEventListener('click', ev => {
      const h = actionMap.get(el) || {};
      let node = ev.target && ev.target.nodeType === 1 ? ev.target : ev.target && ev.target.parentElement;
      while (node) {
        if (node.hasAttribute && node.hasAttribute('data-action')) {
          const name = node.getAttribute('data-action');
          if (typeof h[name] === 'function') {
            if (node.disabled || node.getAttribute('aria-disabled') === 'true') return;
            try { h[name](node, ev); } catch (e) {
              console.error('[CaliLog] action "' + name + '" failed', e);
              toast('Something went wrong there. Please try again.', { error: true });
            }
            return;
          }
        }
        if (node === el) break;
        node = node.parentElement;
      }
    });
  }

  /* ============================================================== header helper */
  function header(title, sub, right) {
    return html`<header class="screen-head"><div class="screen-head-text"><h1 class="screen-title">${title}</h1>${sub ? html`<p class="screen-sub">${sub}</p>` : ''}</div><div class="screen-head-actions">${right || ''}<button type="button" class="icon-btn only-phone" data-shell="settings" aria-label="Settings">${icon('settings', 22)}</button></div></header>`;
  }

  /* ============================================================== toast */
  let toastTimer = 0;
  function toast(message, opts) {
    opts = opts || {};
    if (!ui.toastRoot) { console.log('[CaliLog] ' + message); return; }
    clearTimeout(toastTimer);
    ui.toastRoot.innerHTML = '';
    const t = doc.createElement('div');
    t.className = 'toast' + (opts.error ? ' is-error' : '');
    t.setAttribute('role', opts.error ? 'alert' : 'status');
    t.innerHTML = String(html`<span class="toast-text">${message}</span>${opts.action ? html`<button type="button" class="toast-action">${opts.action.label}</button>` : ''}`);
    const hide = () => {
      clearTimeout(toastTimer);
      if (!t.isConnected) return;
      t.classList.add('is-leaving');
      setTimeout(() => t.remove(), reduceMotion() ? 0 : 200);
    };
    if (opts.action) {
      t.querySelector('.toast-action').addEventListener('click', () => {
        hide();
        try { opts.action.onTap && opts.action.onTap(); } catch (e) { console.error('[CaliLog] toast action failed', e); }
      });
    }
    ui.toastRoot.appendChild(t);
    toastTimer = setTimeout(hide, opts.ms > 0 ? opts.ms : (opts.action ? 5000 : 2500));
  }

  /* ============================================================== sheets */
  let uidN = 0;
  function nextId(p) { uidN++; return p + '-' + uidN; }
  function focusables(root) {
    return Array.from(root.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
      .filter(x => !x.hidden && x.offsetParent !== null);
  }
  function setBackgroundInert() {
    const anyModal = sheets.length > 0 || !!holdState;
    if (ui.root) ui.root.inert = anyModal;
    sheets.forEach((s, i) => { s.layer.inert = i !== sheets.length - 1 || !!holdState; });
  }
  function sheet(opts) {
    opts = opts || {};
    const dismissible = opts.dismissible !== false;
    const acts = Array.isArray(opts.actions) ? opts.actions : [];
    const prevFocus = doc.activeElement;
    const titleId = nextId('sheet-title');
    const hasHead = !!(opts.title || opts.sub);
    const showX = dismissible && !acts.length;
    const layer = doc.createElement('div');
    layer.className = 'sheet-layer' + (opts.wide ? ' is-wide' : '');
    layer.style.zIndex = String(100 + sheets.length * 2);
    layer.innerHTML = String(html`<div class="sheet-backdrop"></div>
<div class="sheet" role="dialog" aria-modal="true" tabindex="-1" ${hasHead && opts.title ? raw('aria-labelledby="' + titleId + '"') : raw('aria-label="Dialog"')}>
  <div class="sheet-card${hasHead ? '' : ' no-head'}">
    ${hasHead ? html`<div class="sheet-head${showX ? ' has-x' : ''}">${opts.title ? html`<h2 class="sheet-title" id="${titleId}">${opts.title}</h2>` : ''}${opts.sub ? html`<p class="sheet-sub">${opts.sub}</p>` : ''}${showX ? html`<button type="button" class="icon-btn sheet-x" data-sheet="x" aria-label="Close">${icon('close', 20)}</button>` : ''}</div>` : ''}
    <div class="sheet-body"></div>
  </div>
  ${acts.length ? html`<div class="sheet-actions">${acts.map((a, i) => html`<button type="button" class="sheet-btn${a.kind === 'primary' ? ' is-primary' : a.kind === 'danger' ? ' is-danger' : ''}" data-sheet-act="${i}">${a.label}</button>`)}</div>` : ''}
</div>`);
    const sheetEl = layer.querySelector('.sheet');
    const body = layer.querySelector('.sheet-body');
    let closed = false;
    const handle = { el: sheetEl, body, close };
    const rec = { layer, handle, dismissible };

    function close() {
      if (closed) return;
      closed = true;
      const i = sheets.indexOf(rec);
      if (i >= 0) sheets.splice(i, 1);
      setBackgroundInert();
      layer.classList.add('is-closing');
      setTimeout(() => { figure.cleanup(layer); layer.remove(); }, reduceMotion() ? 0 : 170);
      if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
      if (typeof opts.onClose === 'function') { try { opts.onClose(); } catch (e) { console.error('[CaliLog] sheet onClose failed', e); } }
    }

    layer.addEventListener('click', ev => {
      const t = ev.target;
      if (t.classList && t.classList.contains('sheet-backdrop')) { if (dismissible) close(); return; }
      const x = t.closest && t.closest('[data-sheet="x"]');
      if (x) { close(); return; }
      const b = t.closest && t.closest('[data-sheet-act]');
      if (b && layer.contains(b) && !b.disabled) {
        const a = acts[+b.getAttribute('data-sheet-act')];
        let r;
        try { r = a && typeof a.onTap === 'function' ? a.onTap(handle) : undefined; } catch (e) { console.error('[CaliLog] sheet action failed', e); r = false; }
        if (r && typeof r.then === 'function') {
          const btns = layer.querySelectorAll('[data-sheet-act]');
          btns.forEach(x2 => { x2.disabled = true; });
          r.then(v => { btns.forEach(x2 => { x2.disabled = false; }); if (v !== false) close(); },
            e => { btns.forEach(x2 => { x2.disabled = false; }); console.error('[CaliLog] sheet action failed', e); });
        } else if (r !== false) close();
      }
    });
    layer.addEventListener('keydown', ev => {
      if (ev.key !== 'Tab') return;
      const f = focusables(sheetEl);
      if (!f.length) { ev.preventDefault(); sheetEl.focus(); return; }
      const first = f[0], last = f[f.length - 1];
      if (ev.shiftKey && (doc.activeElement === first || doc.activeElement === sheetEl)) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && doc.activeElement === last) { ev.preventDefault(); first.focus(); }
    });

    if (typeof opts.body === 'function') { /* called after insertion, below */ }
    else if (opts.body && opts.body.nodeType) body.appendChild(opts.body);
    else if (opts.body != null) body.innerHTML = String(opts.body);

    (ui.overlays || doc.body).appendChild(layer);
    sheets.push(rec);
    setBackgroundInert();
    if (typeof opts.body === 'function') {
      try { opts.body(body, handle); } catch (e) { console.error('[CaliLog] sheet body failed', e); body.innerHTML = String(errorCard('This could not be shown', e)); }
    }
    try { sheetEl.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    return handle;
  }
  function confirmBox(o) {
    o = o || {};
    return new Promise(resolve => {
      let done = false;
      sheet({
        title: o.title || 'Are you sure?', sub: o.text || '',
        actions: [
          { label: o.ok || 'OK', kind: o.danger ? 'danger' : 'primary', onTap() { done = true; resolve(true); } },
          { label: o.cancel || 'Cancel', kind: 'plain', onTap() { done = true; resolve(false); } }
        ],
        onClose() { if (!done) resolve(false); }
      });
    });
  }
  function pick(o) {
    o = o || {};
    const options = Array.isArray(o.options) ? o.options : [];
    return new Promise(resolve => {
      let done = false;
      const h = sheet({
        title: o.title || 'Choose', sub: o.sub,
        body: html`<div role="radiogroup" aria-label="${o.title || 'Choose'}">${options.map((op, i) => {
          const on = o.value !== undefined && op.value === o.value;
          return html`<button type="button" class="pick-row" role="radio" aria-checked="${on ? 'true' : 'false'}" data-pick="${i}"><span class="pick-row-main"><span class="pick-row-label">${op.label}</span>${op.sub ? html`<span class="pick-row-sub">${op.sub}</span>` : ''}</span><span class="pick-row-check">${on ? icon('check', 20) : ''}</span></button>`;
        })}</div>`,
        actions: [{ label: 'Cancel', kind: 'plain', onTap() { done = true; resolve(null); } }],
        onClose() { if (!done) resolve(null); }
      });
      h.body.addEventListener('click', ev => {
        const b = ev.target.closest && ev.target.closest('[data-pick]');
        if (!b) return;
        done = true;
        resolve(options[+b.getAttribute('data-pick')].value);
        h.close();
      });
    });
  }

  /* ============================================================== sound */
  let audioCtx = null;
  function unlockAudio() {
    try {
      const AC = w.AudioContext || w.webkitAudioContext;
      if (!AC) return;
      const activated = !navigator.userActivation || navigator.userActivation.hasBeenActive;
      if (!audioCtx && activated) audioCtx = new AC();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch (e) { /* no audio */ }
  }
  function soundOn() {
    try { const s = S() && S().data && S().data.settings; return !(s && s.restSound === false); } catch (e) { return true; }
  }
  function beep(kind) {
    if (!soundOn()) return;
    unlockAudio();
    if (!audioCtx) return;
    try {
      const t0 = audioCtx.currentTime + 0.02;
      const tones = kind === 'end' ? [[880, 0], [880, 0.24], [1175, 0.48]] : kind === 'go' ? [[660, 0]] : [[1046, 0], [1318, 0.16]];
      tones.forEach(([f, at]) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + at);
        g.gain.exponentialRampToValueAtTime(0.28, t0 + at + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.17);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t0 + at); o.stop(t0 + at + 0.2);
      });
    } catch (e) { /* ignore */ }
  }
  function buzz(pattern) {
    try {
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
    } catch (e) { /* ignore */ }
  }

  /* ============================================================== rest timer */
  const rest = { running: false, endAt: 0, total: 0, label: '', tick: 0, goTimer: 0, bound: false };
  function restEls() {
    if (!ui.rest) return null;
    if (!rest.bound) {
      rest.bound = true;
      ui.rest.addEventListener('click', ev => {
        const b = ev.target.closest && ev.target.closest('[data-rest]');
        if (!b || !rest.running) return;
        const k = b.getAttribute('data-rest');
        if (k === 'skip') { stopRest(); return; }
        const now = Date.now();
        if (k === 'minus') rest.endAt = Math.max(now + 1000, rest.endAt - 15000);
        if (k === 'plus') { rest.endAt += 15000; rest.total = Math.max(rest.total, rest.endAt - now); }
        renderRest();
      });
    }
    return {
      time: ui.rest.querySelector('.restbar-time'), kicker: ui.rest.querySelector('.restbar-kicker'),
      label: ui.rest.querySelector('.restbar-label'), fill: ui.rest.querySelector('.restbar-fill')
    };
  }
  function setDock(onFlag) { doc.documentElement.classList.toggle('rest-on', !!onFlag); }
  function startRest(seconds, opts) {
    const sec = Math.round(Number(seconds) || 0);
    if (sec <= 0) return;
    unlockAudio();
    clearTimeout(rest.goTimer);
    clearInterval(rest.tick);
    rest.running = true;
    rest.total = sec * 1000;
    rest.endAt = Date.now() + sec * 1000;
    rest.label = (opts && opts.label) ? String(opts.label) : '';
    const e = restEls();
    if (!e) return;
    ui.rest.classList.remove('is-go');
    e.kicker.textContent = 'Rest';
    e.label.textContent = rest.label || 'Next set when the clock runs out';
    ui.rest.hidden = false;
    setDock(true);
    rest.tick = setInterval(renderRest, 250);
    renderRest();
  }
  function renderRest() {
    if (!rest.running) return;
    const e = restEls();
    const rem = rest.endAt - Date.now();
    if (rem <= 0) { finishRest(); return; }
    e.time.textContent = fmt.clock(Math.ceil(rem / 1000));
    e.fill.style.transform = 'scaleX(' + Math.max(0, Math.min(1, rem / rest.total)).toFixed(4) + ')';
  }
  function finishRest() {
    rest.running = false;
    clearInterval(rest.tick);
    const e = restEls();
    beep('end');
    buzz([200, 100, 200]);
    ui.rest.classList.add('is-go');
    e.time.textContent = 'Go';
    e.kicker.textContent = 'Rest over';
    e.label.textContent = rest.label ? 'Next set: ' + rest.label : 'Time for your next set';
    rest.goTimer = setTimeout(hideRest, 2000);
  }
  function hideRest() {
    clearTimeout(rest.goTimer);
    if (ui.rest) { ui.rest.hidden = true; ui.rest.classList.remove('is-go'); }
    setDock(false);
  }
  function stopRest() {
    rest.running = false;
    clearInterval(rest.tick);
    hideRest();
  }
  function restState() {
    return { running: rest.running, remaining: rest.running ? Math.max(0, Math.ceil((rest.endAt - Date.now()) / 1000)) : 0, label: rest.label };
  }

  /* ============================================================== hold stopwatch */
  let holdState = null;
  function hold(opts) {
    opts = opts || {};
    if (holdState) holdState.finish(null);
    unlockAudio();
    return new Promise(resolve => {
      const target = Math.max(0, Math.round(Number(opts.targetSec) || 0));
      const label = opts.label ? String(opts.label) : 'Hold';
      const R = 92, C = 2 * Math.PI * R;
      const prevFocus = doc.activeElement;
      const el = doc.createElement('div');
      el.className = 'hold is-getset';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-label', 'Hold timer: ' + label);
      el.innerHTML = String(html`<div class="hold-top"><button type="button" class="btn btn-plain" data-hold="cancel">Cancel</button><div class="hold-label">${label}</div><div class="hold-top-spacer"></div></div>
<div class="hold-main">
  <div class="hold-ring">
    <svg viewBox="0 0 200 200" aria-hidden="true"><circle class="hold-track" cx="100" cy="100" r="${R}" stroke-width="9"/><circle class="hold-prog" cx="100" cy="100" r="${R}" stroke-width="9" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}"/></svg>
    <div class="hold-readout"><div class="hold-phase">Get set</div><div class="hold-time">3</div><div class="hold-target">${target ? 'Target ' + target + ' s' : 'No target'}</div></div>
  </div>
  <p class="hold-hint">Get into position. The clock starts after the countdown.</p>
</div>
<button type="button" class="btn btn-primary btn-lg hold-stop" data-hold="stop">Stop</button>`);
      const q = s => el.querySelector(s);
      const phaseEl = q('.hold-phase'), timeEl = q('.hold-time'), hintEl = q('.hold-hint'), prog = q('.hold-prog');
      const t0 = Date.now(), goAt = t0 + 3000;
      let phase = 'getset', reached = false, timer = 0, wake = null;
      const hs = { finish };
      holdState = hs;

      function tick() {
        const now = Date.now();
        if (now < goAt) { timeEl.textContent = String(Math.ceil((goAt - now) / 1000)); return; }
        if (phase === 'getset') {
          phase = 'hold';
          el.classList.remove('is-getset');
          phaseEl.textContent = 'Holding';
          hintEl.textContent = target ? 'Stop when your form breaks or you reach the target.' : 'Stop when your form breaks.';
          beep('go');
        }
        const ms = now - goAt;
        const sec = Math.floor(ms / 1000);
        timeEl.textContent = sec >= 60 ? fmt.clock(sec) : String(sec);
        const frac = target ? Math.min(1, ms / (target * 1000)) : (ms % 60000) / 60000;
        prog.setAttribute('stroke-dashoffset', (C * (1 - frac)).toFixed(1));
        if (target && !reached && ms >= target * 1000) {
          reached = true;
          el.classList.add('is-reached');
          phaseEl.textContent = 'Target reached';
          hintEl.textContent = 'Nice. Keep going only while your form holds.';
          beep('target');
          buzz(200);
        }
      }
      function finish(v) {
        if (holdState !== hs) return;
        holdState = null;
        clearInterval(timer);
        doc.removeEventListener('keydown', onKey, true);
        doc.removeEventListener('visibilitychange', tick);
        if (wake) { try { wake.release(); } catch (e) { /* ignore */ } }
        el.remove();
        setBackgroundInert();
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
        resolve(v);
      }
      function onKey(ev) {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(null); }
        else if (ev.key === 'Tab') { ev.preventDefault(); const f = focusables(el); const i = f.indexOf(doc.activeElement); f[(i + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus(); }
      }
      el.addEventListener('click', ev => {
        const b = ev.target.closest && ev.target.closest('[data-hold]');
        if (!b) return;
        if (b.getAttribute('data-hold') === 'cancel') { finish(null); return; }
        const now = Date.now();
        if (phase === 'getset' && now < goAt) { finish(null); return; }
        finish({ elapsed: Math.max(0, Math.floor((now - goAt) / 1000)) });
      });
      doc.addEventListener('keydown', onKey, true);
      doc.addEventListener('visibilitychange', tick);
      (ui.overlays || doc.body).appendChild(el);
      setBackgroundInert();
      try { if (navigator.wakeLock && navigator.wakeLock.request) navigator.wakeLock.request('screen').then(l => { if (holdState === hs) wake = l; else l.release(); }).catch(() => {}); } catch (e) { /* ignore */ }
      timer = setInterval(tick, 100);
      tick();
      try { q('.hold-stop').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    });
  }

  /* ============================================================== sync indicator */
  function syncStatus() {
    const store = S();
    try { return store && typeof store.status === 'function' ? store.status() : null; } catch (e) { return null; }
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function indicatorInfo(s) {
    if (!s || !s.configured) return null;
    if (s.authExpired) return { level: 'error', text: 'GitHub sign-in expired', act: 'Fix' };
    if (s.pending > 0 && !s.syncing && (!s.online || s.lastError)) {
      return s.online
        ? { level: 'warn', text: plural(s.pending, 'change', 'changes') + ' waiting to sync', act: 'Retry' }
        : { level: 'warn', text: 'Offline: ' + plural(s.pending, 'change', 'changes') + ' waiting', act: '' };
    }
    return null;
  }
  function updateSync() {
    if (!st.built) return;
    const info = indicatorInfo(syncStatus());
    const showB = !!info && !st.isDesktop;
    ui.banner.hidden = !showB;
    ui.main.classList.toggle('has-banner', showB);
    ui.railSync.hidden = !info;
    if (info) {
      ui.banner.classList.toggle('is-error', info.level === 'error');
      ui.railSync.classList.toggle('is-error', info.level === 'error');
      ui.banner.querySelector('.sync-banner-text').textContent = info.text;
      ui.banner.querySelector('.sync-banner-act').textContent = info.act;
      ui.railSync.querySelector('.rail-sync-text').textContent = info.text + (info.act ? ' \u00b7 ' + info.act : '');
    }
    if (settingsUi.update) settingsUi.update();
  }
  function onSyncTap() {
    const s = syncStatus();
    if (!s || !s.configured || s.authExpired) { settings.open({ section: 'sync' }); return; }
    if (!s.online) { toast('You are offline. Your log is saved on this device and will sync when you are back online.'); return; }
    const store = S();
    Promise.resolve(store.flush()).then(() => {
      const s2 = syncStatus();
      if (s2 && s2.pending) toast(s2.lastError || 'Still waiting to sync. It will try again shortly.', { error: true });
      else toast('Synced with GitHub');
    });
  }
  function syncLine(s) {
    if (!s || !s.configured) return { cls: '', text: 'Not set up' };
    if (s.authExpired) return { cls: 'is-error', text: 'Sign-in expired. Save a new token below.' };
    if (s.syncing) return { cls: 'is-warn', text: 'Syncing\u2026' };
    if (s.pending > 0) return { cls: 'is-warn', text: plural(s.pending, 'change', 'changes') + ' waiting' + (s.online ? '' : ' (offline)') };
    if (s.lastSyncAt) return { cls: 'is-ok', text: 'Synced ' + fmt.ago(s.lastSyncAt) };
    return { cls: 'is-warn', text: 'Set up, not synced yet' };
  }

  /* ============================================================== settings */
  const settingsUi = { handle: null, update: null, follow: null };
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const PROG_DESC = {
    home: 'Seven set days at home: skill, strength, mobility and a rest day.',
    gym: 'One session you repeat 2\u20133 times a week, around your gym days.'
  };
  function settingsBody(el) {
    const store = S(), logic = G();
    const plans = store.data.plans, sett = store.data.settings;
    const cfg = (typeof store.config === 'function' && store.config()) || {};
    const s = syncStatus();
    const line = syncLine(s);
    const t = theme.get();
    const active = plans.active === 'gym' ? 'gym' : 'home';
    const progName = id => { const p = logic.programme(plans, id); return (p && p.name) || (id === 'gym' ? 'Gym week' : 'Home week'); };
    el.innerHTML = String(html`
<section class="set-section" data-sec="programme">
  <h3 class="set-section-title">Programme</h3>
  <div class="seg" role="group" aria-label="Programme">
    <button type="button" class="seg-btn" data-action="prog" data-id="home" aria-pressed="${String(active === 'home')}">${progName('home')}</button>
    <button type="button" class="seg-btn" data-action="prog" data-id="gym" aria-pressed="${String(active === 'gym')}">${progName('gym')}</button>
  </div>
  <p class="set-desc"><strong>${progName('home')}:</strong> ${PROG_DESC.home}<br><strong>${progName('gym')}:</strong> ${PROG_DESC.gym}</p>
</section>
<section class="set-section" data-sec="start">
  <h3 class="set-section-title">Plan start date</h3>
  <div class="row">
    <input class="input grow" type="date" data-ref="started" aria-label="Plan start date" value="${sett.startedOn || ''}">
    <button type="button" class="btn btn-plain btn-sm" data-action="startToday">Today</button>
  </div>
  <p class="set-desc" data-ref="weekline"></p>
  <div class="set-sub" data-ref="firstday" hidden>
    <p class="field-label" id="set-firstday-label">First session of the week falls on</p>
    <div class="seg seg-7" role="group" aria-labelledby="set-firstday-label">${[1, 2, 3, 4, 5, 6, 0].map(d => html`<button type="button" class="seg-btn" data-action="firstday" data-id="${String(d)}" aria-label="${DAY_NAMES[d]}" aria-pressed="false">${DAY_NAMES[d].slice(0, 3)}</button>`)}</div>
    <p class="set-desc" data-ref="firstdayline"></p>
    <p class="set-desc">The whole week moves at once, so today's session may change too. Days you have already logged keep what you did.</p>
    <p class="set-msg" data-ref="firstdaynote" role="status" hidden></p>
  </div>
</section>
<section class="set-section" data-sec="appearance">
  <h3 class="set-section-title">Appearance</h3>
  <div class="seg" role="group" aria-label="Appearance">
    <button type="button" class="seg-btn" data-action="theme" data-id="night" aria-pressed="${String(t === 'night')}">Night</button>
    <button type="button" class="seg-btn" data-action="theme" data-id="dawn" aria-pressed="${String(t === 'dawn')}">Dawn</button>
  </div>
</section>
<section class="set-section" data-sec="sound">
  <label class="switch-row"><span class="grow"><span class="set-section-title switch-title">Rest timer sound</span><span class="set-desc">A short beep when your rest is over and when a hold reaches its target.</span></span>
  <input type="checkbox" class="switch" data-ref="sound" ${sett.restSound === false ? '' : raw('checked')}></label>
</section>
<section class="set-section" data-sec="sync">
  <h3 class="set-section-title">Sync with GitHub</h3>
  <div class="set-status ${line.cls}" data-ref="syncline"><span class="set-status-dot"></span><span data-ref="synctext">${line.text}</span></div>
  <p class="set-desc">Your log is saved on this device. Once this is set up, it is also mirrored to <strong>data/cali/</strong> in a private GitHub repository you own, so other devices can share it. It can be a repository you already use for something else: CaliLog only touches that one folder. Use a fine-grained token limited to that one repository, with Contents set to read and write.</p>
  <div class="set-grid">
    <label class="field"><span class="field-label">Owner</span><input class="input" data-ref="owner" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="your-name" value="${cfg.owner || ''}"></label>
    <label class="field"><span class="field-label">Repository</span><input class="input" data-ref="repo" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="training-data" value="${cfg.repo || ''}"></label>
  </div>
  <label class="field"><span class="field-label">Branch</span><input class="input" data-ref="branch" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="main" value="${cfg.branch || ''}"></label>
  <label class="field"><span class="field-label">Token</span><input class="input" type="password" data-ref="token" autocomplete="off" spellcheck="false" placeholder="${cfg.hasToken ? 'saved' : 'github_pat_\u2026'}" value=""></label>
  <p class="set-msg" data-ref="syncmsg" hidden></p>
  <div class="btn-row">
    <button type="button" class="btn btn-primary btn-sm" data-action="ghSave">Save and test</button>
    <button type="button" class="btn btn-secondary btn-sm" data-action="ghSync" ${cfg.owner ? '' : raw('hidden')}>Sync now</button>
    <button type="button" class="btn btn-danger btn-sm" data-action="ghOff" ${cfg.owner ? '' : raw('hidden')}>Disconnect</button>
  </div>
</section>
<section class="set-section" data-sec="data">
  <h3 class="set-section-title">Your data</h3>
  <div class="btn-row">
    <button type="button" class="btn btn-secondary btn-sm" data-action="export">${icon('download', 18)}Export</button>
    <button type="button" class="btn btn-secondary btn-sm" data-action="import">${icon('upload', 18)}Import</button>
  </div>
  <input type="file" accept="application/json,.json" data-ref="file" hidden>
  <button type="button" class="btn btn-danger btn-sm btn-block" data-action="reset">Reset ${progName(active)} to its default</button>
  <p class="set-desc">Export saves everything as a file you can keep or import on another device. Reset only changes the programme, never your logged sessions.</p>
</section>
<section class="set-section" data-sec="about">
  <h3 class="set-section-title">About</h3>
  <p class="set-desc">CaliLog, your calisthenics log.</p>
  <p class="set-desc" data-ref="version" hidden></p>
  <div class="btn-row" data-ref="updaterow" hidden><button type="button" class="btn btn-secondary btn-sm" data-action="update">Check for updates</button></div>
  <p class="set-msg" data-ref="updatemsg" role="status" hidden></p>
  <p class="set-desc">General training guidance, not medical advice. Sharp or lasting joint pain means back off.</p>
</section>`);
    const ref = n => el.querySelector('[data-ref="' + n + '"]');
    const msg = (text, kind) => { const m = ref('syncmsg'); m.hidden = !text; m.textContent = text || ''; m.className = 'set-msg' + (kind ? ' is-' + kind : ''); };
    const weekLine = () => {
      const so = logic.dowOf(store.data.settings.startedOn) === null ? null : store.data.settings.startedOn;   // not a date: as if not set
      const n = so ? logic.weekNumber(store.data.settings, today()) : null;
      ref('weekline').textContent = !so ? 'Set the day you started, so the app knows which week of the plan you are in.'
        : n ? 'You are in week ' + n + ' of your plan.' : 'Your plan starts on ' + fmt.date(so, 'long') + '.';
    };
    weekLine();
    // The weekday the week's first session falls on (weekly programmes only), and the week that follows from it.
    const firstDayUi = () => {
      const box = ref('firstday');
      const first = logic.firstDay(store.data.plans);
      box.hidden = first === null;
      if (first === null) return;
      box.querySelectorAll('[data-action="firstday"]').forEach(x => x.setAttribute('aria-pressed', String(Number(x.getAttribute('data-id')) === first)));
      const p = logic.programme(store.data.plans);
      /* Only days with a real weekday are listed, and a day without a named type is called a session: a damaged plan
         (a hand-edited backup, a bad sync file) must never keep Settings, where it can be reset, from opening. */
      const real = d => !!d && typeof d === 'object' && Number.isInteger(d.dow) && d.dow >= 0 && d.dow <= 6;
      const week = (Array.isArray(p.days) ? p.days : []).filter(real).sort((a, b) => ((a.dow - first + 7) % 7) - ((b.dow - first + 7) % 7));
      ref('firstdayline').textContent = 'Your week: ' + week.map(d => DAY_NAMES[d.dow].slice(0, 3) + ' ' + (typeof d.type === 'string' && d.type ? d.type : 'session')).join(', ') + '.';
      /* "Week 2", "Week 3" ... begin on the weekday of the plan start date, the sessions on the weekday chosen here.
         Nothing forces the two to agree, so say it when they do not. */
      const startDow = logic.dowOf(store.data.settings.startedOn);
      const note = ref('firstdaynote');
      note.hidden = startDow === null || startDow === first;
      note.textContent = note.hidden ? '' : 'Your plan start date is a ' + DAY_NAMES[startDow] + ', but the first session is on ' + DAY_NAMES[first] +
        '. Make them match (set the start date to a ' + DAY_NAMES[first] + ', or choose ' + DAY_NAMES[startDow].slice(0, 3) +
        ' here) and each week of your plan begins with its first session.';
    };
    firstDayUi();
    settingsUi.update = () => {
      const l = syncLine(syncStatus());
      const box = ref('syncline');
      if (!box) return;
      box.className = 'set-status ' + l.cls;
      ref('synctext').textContent = l.text;
    };
    /* The plan and the start date can change while this sheet is open (a pull from the other device, another tab of
       the app). The rows that show them follow, so that a press never acts on what is no longer true. */
    settingsUi.follow = () => {
      if (!el.isConnected) return;
      const id = store.data.plans.active === 'gym' ? 'gym' : 'home';
      el.querySelectorAll('[data-action="prog"]').forEach(x => x.setAttribute('aria-pressed', String(x.getAttribute('data-id') === id)));
      const r = el.querySelector('[data-action="reset"]');
      if (r) r.textContent = 'Reset ' + progName(id) + ' to its default';
      const date = ref('started'), started = store.data.settings.startedOn || '';
      if (date.value !== started) date.value = started;     // (the field keeps the focus after a date was picked)
      ref('sound').checked = store.data.settings.restSound !== false;
      weekLine();
      firstDayUi();
    };
    const setStart = v => {
      store.data.settings.startedOn = v || null;
      store.save('settings');
      weekLine();
      firstDayUi();
      refresh();
    };
    ref('started').addEventListener('change', e => setStart(parts(e.target.value) ? e.target.value : null));
    ref('sound').addEventListener('change', e => { store.data.settings.restSound = !!e.target.checked; store.save('settings'); });
    ref('file').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) importFile(f);
    });
    // The message is put in after its (empty) element is shown, so a screen reader announces it.
    const sayUpdate = text => { const m = ref('updatemsg'); m.textContent = ''; m.hidden = !text; if (text) setTimeout(() => { if (el.isConnected) m.textContent = text; }, 60); };
    const offerReload = () => { const b = el.querySelector('[data-action="update"]'); b.textContent = 'Reload to update'; b.setAttribute('data-ready', '1'); sayUpdate('A new version is ready.'); };
    if (update.supported) {
      update.version().then(id => {
        if (!el.isConnected) return;
        ref('version').textContent = id ? 'Version ' + String(id).slice(0, 8) : 'Not stored for offline use yet.';
        ref('version').hidden = false;
        ref('updaterow').hidden = !id;                       // nothing to update while no version is stored
      });
      update.ready().then(ready => { if (ready && el.isConnected) offerReload(); });
    }
    actions(el, {
      update(b) {
        if (b.getAttribute('data-ready') === '1') { update.apply(); return; }
        if (b.getAttribute('aria-disabled') === 'true') return;       // already looking; the button keeps the focus
        b.setAttribute('aria-disabled', 'true');
        sayUpdate('Looking for a new version\u2026');
        update.check().then(r => {
          if (!el.isConnected) return;
          b.removeAttribute('aria-disabled');
          if (r === 'ready') offerReload();
          else sayUpdate(r === 'current' ? 'You have the latest version.'
            : r === 'offline' ? 'Could not reach the server. Try again when you are online.'
            : r === 'failed' ? 'The new version could not be downloaded completely. It will be tried again later.'
            : r === 'downloading' ? 'A new version is still downloading. Look again in a minute.'
            : 'Updates are not available here.');
        });
      },
      prog(b) {
        const id = b.getAttribute('data-id');
        if (store.data.plans.active === id) return;
        store.data.plans.active = id;
        store.save('plans');
        el.querySelectorAll('[data-action="prog"]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        const r = el.querySelector('[data-action="reset"]');
        if (r) r.textContent = 'Reset ' + progName(id) + ' to its default';
        firstDayUi();
        refresh();
        toast('Switched to ' + progName(id));
      },
      startToday() { const v = today(); ref('started').value = v; setStart(v); },
      firstday(b) {
        const dow = Number(b.getAttribute('data-id'));
        if (!logic.setFirstDay(store.data.plans, store.data.plans.active, dow)) return;
        store.save('plans');
        firstDayUi();
        refresh();
        toast('Your week now starts on ' + DAY_NAMES[dow]);
      },
      theme(b) {
        theme.set(b.getAttribute('data-id'));
        el.querySelectorAll('[data-action="theme"]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      },
      ghSave(b) {
        const owner = ref('owner').value.trim(), repo = ref('repo').value.trim();
        if (!owner || !repo) { msg('Fill in the owner and the repository first.', 'error'); return; }
        b.disabled = true;
        b.textContent = 'Testing\u2026';
        msg('Checking the repository and token\u2026');
        Promise.resolve(store.configure({ token: ref('token').value.trim(), owner, repo, branch: ref('branch').value.trim() }))
          .then(res => {
            res = res || {};
            msg(res.message || (res.ok ? 'Connected.' : 'That did not work.'), res.ok ? 'ok' : 'error');
            if (res.ok) {
              ref('token').value = '';
              const c2 = store.config() || {};
              ref('token').placeholder = c2.hasToken ? 'saved' : 'github_pat_\u2026';
              if (c2.branch) ref('branch').value = c2.branch;
              el.querySelector('[data-action="ghSync"]').hidden = false;
              el.querySelector('[data-action="ghOff"]').hidden = false;
            }
          })
          .catch(e => msg('That did not work: ' + ((e && e.message) || e), 'error'))
          .then(() => { b.disabled = false; b.textContent = 'Save and test'; updateSync(); });
      },
      ghSync(b) {
        const s0 = syncStatus();
        if (!s0 || !s0.configured) { msg('Set up the repository and token first.', 'error'); return; }
        if (s0.authExpired) { msg('The sign-in expired. Paste a new token and tap Save and test.', 'error'); return; }
        b.disabled = true;
        msg('Syncing\u2026');
        Promise.resolve(store.pull()).then(() => store.flush()).catch(() => {}).then(() => {
          b.disabled = false;
          const s1 = syncStatus() || {};
          if (s1.pending || s1.authExpired) msg(s1.lastError || 'Some changes are still waiting. It will try again shortly.', 'error');
          else msg('Up to date.', 'ok');
          updateSync();
        });
      },
      ghOff() {
        confirmBox({ title: 'Disconnect GitHub?', text: 'Your log stays on this device. Nothing is deleted from GitHub. You can connect again any time.', ok: 'Disconnect', danger: true })
          .then(yes => {
            if (!yes) return;
            store.disconnect();
            ['owner', 'repo', 'branch', 'token'].forEach(k => { ref(k).value = ''; });
            ref('token').placeholder = 'github_pat_\u2026';
            el.querySelector('[data-action="ghSync"]').hidden = true;
            el.querySelector('[data-action="ghOff"]').hidden = true;
            msg('Disconnected. Your log is still saved on this device.', 'ok');
            updateSync();
          });
      },
      export() { exportData(); },
      import() { ref('file').click(); },
      reset() {
        const id = store.data.plans.active === 'gym' ? 'gym' : 'home';
        confirmBox({ title: 'Reset ' + progName(id) + '?', text: 'Your changes to this programme are replaced with the original plan. Your logged sessions are kept.', ok: 'Reset', danger: true })
          .then(yes => {
            if (!yes) return;
            logic.resetProgramme(store.data.plans, id);
            store.save('plans');
            if (el.isConnected) firstDayUi();
            refresh();
            toast(progName(id) + ' is back to its default');
          });
      }
    });
  }
  function exportData() {
    try {
      const data = S().exportAll();
      const name = 'calilog-' + today() + '.json';
      const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = name;
      a.hidden = true;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('Saved ' + name);
    } catch (e) {
      console.error('[CaliLog] export failed', e);
      toast('Export failed. Please try again.', { error: true });
    }
  }
  function importFile(file) {
    const reader = new FileReader();
    reader.onerror = () => toast('That file could not be read.', { error: true });
    reader.onload = () => {
      const text = String(reader.result || '');
      pick({
        title: 'Import ' + file.name,
        options: [
          { value: 'merge', label: 'Merge with what is here', sub: 'Keeps everything on this device and adds what is new in the file.' },
          { value: 'replace', label: 'Replace everything', sub: 'This device ends up exactly like the file. Anything not in it is removed.' }
        ]
      }).then(mode => {
        if (!mode) return null;
        if (mode === 'merge') return mode;
        return confirmBox({ title: 'Replace all your data?', text: 'Sessions, programmes and settings that are not in the file will be removed, here and on your synced devices.', ok: 'Replace', danger: true })
          .then(yes => (yes ? mode : null));
      }).then(mode => {
        if (!mode) return;
        let res;
        try { res = S().importAll(text, { mode }); } catch (e) { res = { ok: false, message: 'That file could not be imported.' }; }
        res = res || {};
        toast(res.message || (res.ok ? 'Imported.' : 'That file could not be imported.'), { error: !res.ok });
        if (res.ok) refresh();
      });
    };
    reader.readAsText(file);
  }
  const settings = {
    open(o) {
      if (settingsUi.handle) { settingsUi.handle.close(); }
      const h = sheet({
        title: 'Settings', body: settingsBody, wide: true,
        onClose() { if (settingsUi.handle === h) { settingsUi.handle = null; settingsUi.update = null; settingsUi.follow = null; } }
      });
      settingsUi.handle = h;
      /* Look at what the other device saved before anything is changed here, so the rows show what is true now. The
         plan and the settings merge piece by piece (js/store.js), so a change made here cannot undo a different one
         made there; for one and the same piece the later change wins, and that should be a change made knowingly.
         (Nothing happens without sync, offline, or while the GitHub sign-in is refused.) */
      try { const st = S(); if (st && typeof st.pull === 'function') Promise.resolve(st.pull()).catch(() => { /* the sync line reports it */ }); } catch (e) { /* no sync */ }
      if (o && o.section) {
        const sec = h.body.querySelector('[data-sec="' + o.section + '"]');
        if (sec) setTimeout(() => sec.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' }), 60);
      }
      return h;
    }
  };

  /* ============================================================== global events */
  function onShellClick(ev) {
    const t = ev.target && ev.target.closest && ev.target.closest('[data-shell]');
    if (!t) return;
    const k = t.getAttribute('data-shell');
    if (k === 'tab') {
      const tab = t.getAttribute('data-tab');
      if (tab === st.tab && !st.stack.length) {
        const sec = ui.screens[tab].sec;
        try { sec.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); } catch (e) { sec.scrollTop = 0; }
      } else go(tab);
    } else if (k === 'settings') settings.open();
    else if (k === 'back') back();
    else if (k === 'close') closeDetail();
    else if (k === 'sync') onSyncTap();
    else if (k === 'reload') location.reload();
  }
  function onKey(ev) {
    if (ev.key !== 'Escape' || holdState) return;
    if (sheets.length) {
      const top = sheets[sheets.length - 1];
      if (top.dismissible) { ev.preventDefault(); top.handle.close(); }
      return;
    }
    const tag = ev.target && ev.target.tagName;
    if (st.stack.length && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') { ev.preventDefault(); back(); }
  }
  function checkDay() {
    const t = today();
    if (st.lastToday && t !== st.lastToday) refresh();
    st.lastToday = t;
  }
  function onLayout() {
    const d = !!(w.matchMedia && w.matchMedia(DESKTOP_MQ).matches);
    if (d === st.isDesktop) return;
    st.isDesktop = d;
    updateHeads();
    ui.screensWrap.inert = pages.length > 0 && !d;
    updateSync();
    emit('layout', { isDesktop: d });
    refresh();
  }
  function registerPwa() {
    if (!/^https?:$/.test(location.protocol)) return;
    if (!doc.querySelector('link[rel="manifest"]')) {
      const l = doc.createElement('link');
      l.rel = 'manifest';
      l.href = 'manifest.json';
      doc.head.appendChild(l);
    }
    if ('serviceWorker' in navigator) registerWorker(navigator.serviceWorker);
  }
  /* The service worker (sw.js) keeps one complete version of the app on the device. A newer version is downloaded in
     the background and then WAITS: it takes over when the app is next opened after being closed, or at once when
     "Reload" is pressed, in the notice shown here or in Settings. `update` is what Settings uses. */
  const update = {
    supported: false,                                      // true once a service worker is being registered
    version() { return Promise.resolve(null); },           // -> the id of the version in use, or null
    ready() { return Promise.resolve(false); },            // -> is a newer version downloaded and waiting?
    check() { return Promise.resolve('none'); },           // asks the server -> 'ready' | 'current' | 'downloading' | 'failed' | 'offline' | 'none'
    apply() {}                                             // switch to the waiting version (reloads the page)
  };
  function registerWorker(sw) {
    let askedAt = 0;                         // when this page asked for the switch (0: it did not)
    let had = !!sw.controller;               // a worker already controlled this page when it loaded
    let again = null;
    const reload = () => location.reload();
    // Not in the middle of something: an open sheet, a hold being timed, a running rest, or a notice with a button
    // (such as Undo) that this notice would replace.
    const inTheWay = () => sheets.length > 0 || !!holdState || rest.running || !!doc.querySelector('.toast-action');
    function switchNow(reg) {
      if (!reg.waiting) { reload(); return; }
      askedAt = Date.now();
      reg.waiting.postMessage({ type: 'calilog-activate' });
      setTimeout(() => { if (askedAt) offer(reg); }, 6000);                      // it has not taken over yet: show the notice again
    }
    function offer(reg) {
      clearTimeout(again);
      if (!reg.waiting || !sw.controller) return;          // nothing is waiting, or this is the very first install
      if (inTheWay()) { again = setTimeout(() => offer(reg), 8000); return; }
      toast('A new version of CaliLog is ready.', { ms: 15000, action: { label: 'Reload', onTap: () => switchNow(reg) } });
    }
    const watch = (reg, w) => { if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(reg); }); };
    sw.addEventListener('controllerchange', () => {
      // The switch this page asked for may come late (the old worker finishes what it was doing first).
      if (askedAt && Date.now() - askedAt < 60000) { askedAt = 0; reload(); return; }
      askedAt = 0;
      if (had) toast('CaliLog was updated.', { ms: 15000, action: { label: 'Reload', onTap: reload } });   // not asked for by this page
      had = true;
    });
    // updateViaCache 'none': the browser always asks the server for sw.js itself, never an old stored copy.
    const registered = sw.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      offer(reg);                                          // one was downloaded earlier and is still waiting
      watch(reg, reg.installing);                          // a download that began before this code ran
      reg.addEventListener('updatefound', () => watch(reg, reg.installing));
      let checked = Date.now();
      doc.addEventListener('visibilitychange', () => {
        if (doc.visibilityState !== 'visible') return;
        offer(reg);
        if (Date.now() - checked > 10 * 60 * 1000) { checked = Date.now(); reg.update().catch(() => { /* offline: try again next time */ }); }
      });
      return reg;
    }).catch(e => { console.warn('[CaliLog] service worker not registered', e); return null; });

    update.supported = true;
    update.version = () => new Promise(resolve => {
      const w = sw.controller;
      if (!w) { resolve(null); return; }
      const ch = new MessageChannel();
      const t = setTimeout(() => resolve(null), 1500);
      ch.port1.onmessage = e => { clearTimeout(t); resolve((e.data && e.data.id) || null); };
      try { w.postMessage({ type: 'calilog-version' }, [ch.port2]); } catch (e) { clearTimeout(t); resolve(null); }
    });
    update.ready = () => registered.then(reg => !!(reg && reg.waiting && sw.controller));
    update.apply = () => { registered.then(reg => { if (reg) switchNow(reg); }); };
    update.check = () => registered.then(reg => {
      if (!reg) return 'none';
      if (reg.waiting) return 'ready';
      return reg.update().then(() => new Promise(resolve => {
        if (reg.waiting) { resolve('ready'); return; }
        const w = reg.installing;
        if (!w) { resolve('current'); return; }
        const t = setTimeout(() => resolve('downloading'), 20000);
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' || w.state === 'activated') { clearTimeout(t); resolve('ready'); }
          else if (w.state === 'redundant') { clearTimeout(t); resolve('failed'); }
        });
      }), () => 'offline');
    });
  }

  /* ============================================================== shared state, exercises and sessions */
  const appState = { todayDate: null, todaySessionId: null };

  /* Send the user to Today for a date (null or today = today), optionally pinned to one session of that date. */
  function showDay(date, sessionId) {
    const d = typeof date === 'string' && parts(date) && date !== today() ? date : null;
    appState.todayDate = d;
    appState.todaySessionId = typeof sessionId === 'string' && sessionId ? sessionId : null;
    st.dirty.today = true;
    if (st.tab === 'today') refresh();
    go('today');
  }

  function copy(v) { return JSON.parse(JSON.stringify(v)); }

  /* A custom exercise from CaliStore.custom() in the same shape as a library exercise. */
  function expandCustom(c) {
    const sec = c.unit === 'sec';
    return {
      id: c.id, name: c.name, category: c.category || 'other', kind: 'work', unit: sec ? 'sec' : 'reps', perSide: c.perSide === true,
      level: 1, equipment: [], muscles: [], summary: '', setup: [], cues: [], mistakes: [], practice: '',
      dosage: { sets: [3, 3], range: sec ? [20, 30] : [8, 12], restSec: [60, 90], rir: [1, 3], perWeek: [1, 3] },
      goal: null, goalPhase: null, prev: null, next: null, nextWhen: null, paths: [], alt: [], safety: null, custom: true
    };
  }
  function exercise(id) {
    if (typeof id !== 'string' || !id) return null;
    const lib = L();
    const e = lib && lib.exercise(id);
    if (e) return e;
    const store = S();
    const c = store && typeof store.get === 'function' ? store.get('custom', id) : null;
    return c ? expandCustom(c) : null;
  }
  function exercises(opts) {
    const includeCustom = !(opts && opts.includeCustom === false);
    const lib = L();
    const out = lib ? lib.EXERCISES.slice() : [];
    if (includeCustom && S() && typeof S().custom === 'function') {
      const have = {};
      out.forEach(e => { have[e.id] = true; });
      S().custom().filter(c => c && !have[c.id])
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
        .forEach(c => out.push(expandCustom(c)));
    }
    return out;
  }

  function newestSession(list) {
    let best = null;
    list.forEach(s => { if (!best || (Number(s.updatedAt) || 0) >= (Number(best.updatedAt) || 0)) best = s; });
    return best;
  }
  /* The one session that belongs to a date under the active programme (see the header). Always re-reads the store. */
  function sessionFind(dateStr) {
    const store = S(), logic = G();
    if (!parts(dateStr) || !store || !logic) return null;
    const list = store.sessions().filter(s => s.date === dateStr);
    const pin = appState.todaySessionId ? list.find(s => s.id === appState.todaySessionId) : null;
    if (pin) return pin;
    const plans = store.data.plans;
    const hit = logic.dayFor(plans, dateStr);
    const day = hit && hit.day && Array.isArray(hit.day.items) && hit.day.items.length ? hit.day : null;
    let found = day ? newestSession(list.filter(s => s.dayId === day.id))
      : newestSession(list.filter(s => s.dayId == null));
    const future = dateStr >= today();
    if (!found || logic.isEmpty(found)) {
      /* The week can be moved (CaliLogic.setFirstDay), on this device or on another one that syncs, and the day
         planned for a date is then a different one. A session that this programme, or no plan day, already has on
         the date stays the date's session: one with something logged in it first, then the match above, then any
         other. So neither logged sets nor numbers entered and not ticked yet leave Today, and no tick starts a
         second session. Today offers the session the plan now has (its "Start that session"). */
      const prog = logic.programme(plans);
      if (prog && prog.schedule === 'weekly') {
        const mine = list.filter(s => s.dayId == null || (prog.id != null && s.programmeId === prog.id));
        /* "any other" must at least hold an exercise: an extra session begun and left without one has nothing to keep */
        found = newestSession(mine.filter(s => !logic.isEmpty(s))) || found || newestSession(mine.filter(s => Array.isArray(s.items) && s.items.length > 0));
      }
    }
    if (!found && !future) found = newestSession(list);
    if (found && future && day && found.dayId === day.id && logic.syncSession(found, day)) found = sessionSave(found);
    return found;
  }
  function sessionEnsure(dateStr) {
    const found = sessionFind(dateStr);
    if (found) return found;
    const store = S(), logic = G();
    if (!parts(dateStr)) throw new Error('CaliApp.session.ensure needs a date like 2026-12-07');
    const hit = logic.dayFor(store.data.plans, dateStr);
    const hasItems = !!(hit && hit.day && Array.isArray(hit.day.items) && hit.day.items.length);
    const o = { id: store.uid('s'), date: dateStr, now: Date.now() };
    const s = hasItems ? logic.newSession(Object.assign(o, { programme: hit.programme, day: hit.day })) : logic.blankSession(o);
    return sessionSave(s);
  }
  function sessionSave(session) {
    const store = S();
    store.upsert('sessions', session);
    const set = store.data.settings;
    if (set && !set.startedOn) {
      let first = null;
      /* only a session with something in it starts "week 1": opening a day or an empty ensure does not */
      store.sessions().forEach(s => { if (parts(s.date) && !G().isEmpty(s) && (first === null || s.date < first)) first = s.date; });
      /* Filled in by the app, not typed: { stamp: false } dates it right after the empty value it replaces. It reaches
         the other device, and a start date somebody typed there wins over it whenever that was (js/store.js, save). */
      if (first) { set.startedOn = first; store.save('settings', { stamp: false }); }
    }
    return store.get('sessions', session.id) || session;
  }
  function sessionRemove(id) {
    const store = S();
    const rec = store.get('sessions', id);
    const saved = rec ? copy(rec) : null;
    if (rec) store.remove('sessions', id);
    return function restore() { return saved ? sessionSave(copy(saved)) : null; };
  }

  /* ============================================================== boot */
  let bootPromise = null;
  function boot() {
    if (bootPromise) return bootPromise;
    bootPromise = (async () => {
      applyTheme(readTheme());
      const store = S(), logic = G();
      try { if (store && typeof store.init === 'function') await store.init(); }
      catch (e) { console.error('[CaliLog] store init failed', e); }
      try {
        /* Seeding defaults is not a user edit: stamp:false keeps updatedAt as it was, so on a new device the freshly
           seeded programmes never look newer than the user's synced ones (see save() in js/store.js). */
        if (store && logic && logic.ensurePlans(store.data.plans)) store.save('plans', { stamp: false });
      } catch (e) { console.error('[CaliLog] plans could not be prepared', e); }
      st.isDesktop = !!(w.matchMedia && w.matchMedia(DESKTOP_MQ).matches);
      buildLayout();
      doc.addEventListener('click', onShellClick);
      doc.addEventListener('keydown', onKey);
      w.addEventListener('popstate', onHistory);
      w.addEventListener('hashchange', onHistory);
      if (w.matchMedia) {
        const mq = w.matchMedia(DESKTOP_MQ);
        if (mq.addEventListener) mq.addEventListener('change', onLayout); else if (mq.addListener) mq.addListener(onLayout);
      }
      doc.addEventListener('visibilitychange', () => {
        if (doc.hidden) return;
        checkDay();
        renderRest();
      });
      setInterval(checkDay, 60000);
      st.lastToday = today();
      try { history.replaceState({ caliIdx: 0 }, '', location.hash || '#/today'); } catch (e) { /* ignore */ }
      st.histIdx = 0;
      st.hist[0] = location.hash;
      applyRoute();
      if (store && typeof store.on === 'function') {
        store.on('change', () => { refresh(); if (settingsUi.follow) settingsUi.follow(); });
        store.on('sync', () => updateSync());
      }
      updateSync();
      registerPwa();
      st.booted = true;
    })();
    return bootPromise;
  }

  /* ============================================================== public API */
  const CaliApp = {
    boot,
    go, open, replace, back, closeDetail, route,
    registerScreen, registerView, refresh, on, off, actions,
    isDesktop: () => st.isDesktop,
    esc, html, raw, icon, header,
    fmt, cat, figure,
    toast, sheet, confirm: confirmBox, pick,
    timer: { rest: startRest, stopRest, restState, hold },
    settings, theme,
    today,
    state: appState,
    showDay,
    exercise, exercises,
    // the tail of a store id: a per-page counter and four random characters
    slotTag: () => String(S().uid('')).slice(-6),
    session: { find: sessionFind, ensure: sessionEnsure, save: sessionSave, remove: sessionRemove }
  };
  Object.defineProperty(CaliApp, 'store', { get: () => w.CaliStore, enumerable: true });
  Object.defineProperty(CaliApp, 'lib', { get: () => w.CaliLib, enumerable: true });
  Object.defineProperty(CaliApp, 'logic', { get: () => w.CaliLogic, enumerable: true });
  w.CaliApp = CaliApp;
})();
