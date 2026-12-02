/*
 * js/figure.js  ->  window.CaliFigure                                    renderer style "Mannequin"
 *
 * Draws CaliLog's side-view exercise figure as inline SVG: a friendly artist's mannequin made of filled,
 * softly tapered capsules (full thighs and upper arms, tapered shins and forearms), a torso shaped along
 * the spine curve, a solid head with a small nose and eye showing where it faces, mitten hands (fists
 * around a bar or a parallette handle) and wedge feet. Near limbs use --fig-body, the far arm and leg
 * --fig-far, and the working parts (spec.focus) --fig-focus. Flat fills only: no gradients, filters,
 * clip paths or element ids. Everything is drawn from CaliFigureCore.sample() / solve() joints; this
 * file has no kinematics of its own.
 *
 * Requires js/figure-core.js (window.CaliFigureCore) and the pose files. Classic script, one IIFE, one
 * global. Injects one <style data-cf> element (all classes prefixed cf-) on first use.
 *
 * API
 *   CaliFigure.VERSION  '1.0.0'          CaliFigure.STYLE  'mannequin'
 *   has(id) -> boolean                   true when CaliFigureCore has a pose for that id
 *   still(id, opts?) -> string           complete inline <svg> markup ('' for an unknown id)
 *       opts.at     0..1 loop position (default: spec.still)
 *       opts.thumb  true: simplified drawing for 40-64 px (no guides / labels / ghost / eye, bolder
 *                   shapes). The viewBox is a square around the body at that position plus the prop
 *                   its hands or feet touch (bar, handles, seat, wall face), padded 8 %; the floor
 *                   line is framed and drawn only when the lowest body point is within 25 units of it
 *       opts.focus  default true; false draws every part in body colours
 *       opts.title  accessible name (role="img" aria-label); without it the svg is aria-hidden
 *     The svg has viewBox "x -(y+h) w h" for the view { x, y, w, h } in figure units (y negated), width
 *     100%, no height (CSS sizes it), preserveAspectRatio xMidYMid meet. Content outside the viewBox
 *     (the floor line, walls) shows when the box is wider than the view, so the figure never floats.
 *   mount(el, id, opts?) -> controller | null
 *       opts { autoplay: true, controls: true, speed: 1, loop: true }. Replaces el's contents (a second
 *       mount on the same el destroys the first). Unknown id: returns null and leaves el untouched
 *       (except that a previous CaliFigure instance on el is destroyed).
 *       controller: play() pause() toggle() setSpeed(n) (clamped 0.25..2) seek(t) (0..1, draws that
 *       instant, does not change playing) step(dir) (+1 / -1: next / previous step frame, pauses)
 *       destroy() on(event, fn) -> unsubscribe function; getters playing, t, speed.
 *       events: 'frame' { t, label, index } after every drawn frame; 'state' { playing, speed }.
 *       Step frames = the spec's frame times except at 1 and except a "same" frame that only repeats
 *       the previous frame with the same label (a pause); the progress track shows them as ticks.
 *       Without autoplay (or with prefers-reduced-motion: reduce) the figure starts paused at
 *       spec.still. If the reduced-motion setting is switched on while mounted, a playing figure pauses;
 *       switching it off resumes only a figure it paused. Play time comes from rAF timestamps (one
 *       shared rAF loop for all instances; an instance that throws is reported asynchronously and does
 *       not stop the others); an instance only runs while it is on screen (IntersectionObserver) and the
 *       page is visible. After destroy() every method is a no-op and playing is false.
 *       Holds (spec.hold) breathe while playing: the chest widens by up to 0.9 units (contacts never move).
 *       While the pose is away from frame 0, a faint ghost of frame 0 is shown (also in non-thumb stills);
 *       under html[data-theme="dawn"] its strength is scaled by .55 so it is as faint as in Night.
 *     DOM: el > div.cf-root > div.cf-stage > svg.cf-svg, then (controls) div.cf-label (fixed 34 px, the
 *     phase label, wraps onto two lines, one step smaller if it needs more; never an ellipsis) and
 *     div.cf-bar with button.cf-prev, button.cf-play, button.cf-next, div.cf-track
 *     (div.cf-fill + span.cf-tick per step frame) and button.cf-slow (0.5x toggle, aria-pressed).
 *     The stage svg is capped at max-height 420px (override .cf-stage .cf-svg in app CSS if needed).
 *
 * COLOURS (CSS custom properties, read from the cascade; fallbacks are the app tokens)
 *   --fig-body (var(--text))  near body        --fig-far (var(--t2))    far arm and leg
 *   --fig-focus (var(--accent)) working parts   --fig-prop (var(--t3))   props
 *   --fig-floor (var(--t3))   floor line       --fig-guide (var(--t2))  guides, labels, ghost
 *   --fig-bg (transparent)    painted behind the figure. The thin "cut" lines that separate a near limb
 *                             from the body behind it, the eye and the text halo use var(--fig-bg) and
 *                             fall back to var(--s1) (the card colour) while --fig-bg is unset.
 *   Every colour var() chain reaches an app token (--text, --t2, --t3, --accent, --s1 ...) before its
 *   literal Night fallback; the background rect has no literal at all (unset --fig-bg -> fill:none).
 *   The far focus colour mixes --fig-focus with --fig-far (color-mix, plain focus colour where
 *   color-mix is unsupported). Controls use --text, --t2, --s2, --s3, --accent, --accent-d, --bg, --border.
 *
 * FOCUS MAPPING   arms: upper arms + forearms   shoulders: deltoid caps   wrists: wrist cuff + hand
 *   legs: thighs + shins   hips: torso pelvis band + near hip cap   chest: front upper torso
 *   back: back half of the upper torso   core: the midsection band.
 *
 * Checks: tools/contact-sheet.html?fig=js/figure.js (stills), and a demo page driven by tools/browser.js.
 */
(function () {
  'use strict';

  var VERSION = '1.0.0';
  var STYLE = 'mannequin';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var TAU = Math.PI * 2;

  function core() { return window.CaliFigureCore; }

  // ------------------------------------------------------------------------------------- small helpers
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function f2(v) { var r = Math.round(v * 100) / 100; return String(r === 0 ? 0 : r); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function dir(deg) { var r = deg * Math.PI / 180; return [Math.cos(r), Math.sin(r)]; }
  function add(p, q) { return [p[0] + q[0], p[1] + q[1]]; }
  function sub(p, q) { return [p[0] - q[0], p[1] - q[1]]; }
  function mul(p, k) { return [p[0] * k, p[1] * k]; }
  function lerp(p, q, t) { return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
  function dist(p, q) { return Math.sqrt((q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1])); }
  function unit(v) { var l = Math.sqrt(v[0] * v[0] + v[1] * v[1]); return l > 1e-9 ? [v[0] / l, v[1] / l] : [0, 0]; }
  function polar(p, deg, len) { var d = dir(deg); return [p[0] + d[0] * len, p[1] + d[1] * len]; }
  function quad(a, c, b, t) {
    var u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
  }
  // world point [x, y] (y up) -> svg coordinates (y down)
  function sv(p) { return [p[0], -p[1]]; }
  function pt(s) { return f2(s[0]) + ' ' + f2(s[1]); }

  // ------------------------------------------------------------------------------------- path builders
  // circle around world point c
  function circleD(c, r) {
    var s = sv(c), R = f2(r);
    return 'M' + f2(s[0] - r) + ' ' + f2(s[1]) + 'A' + R + ' ' + R + ' 0 1 0 ' + f2(s[0] + r) + ' ' + f2(s[1]) +
      'A' + R + ' ' + R + ' 0 1 0 ' + f2(s[0] - r) + ' ' + f2(s[1]) + 'Z';
  }
  // Tapered capsule from world point A (radius ra) to B (radius rb). bl / br bulge the two long sides
  // outward (left / right of A->B in svg space) by about that many units, peaking near fraction f.
  function capsule(A, B, ra, rb, bl, br, f) {
    var a = sv(A), b = sv(B), dx = b[0] - a[0], dy = b[1] - a[1], d = Math.sqrt(dx * dx + dy * dy);
    if (d < 0.05 || d <= Math.abs(ra - rb) + 0.05) return circleD(ra >= rb ? A : B, Math.max(ra, rb));
    var ux = dx / d, uy = dy / d, nx = -uy, ny = ux;
    var s = (ra - rb) / d, c = Math.sqrt(1 - s * s);
    var m1x = s * ux + c * nx, m1y = s * uy + c * ny, m2x = s * ux - c * nx, m2y = s * uy - c * ny;
    var A1 = [a[0] + ra * m1x, a[1] + ra * m1y], B1 = [b[0] + rb * m1x, b[1] + rb * m1y];
    var A2 = [a[0] + ra * m2x, a[1] + ra * m2y], B2 = [b[0] + rb * m2x, b[1] + rb * m2y];
    var c1 = lerp(A1, B1, f), c2 = lerp(A2, B2, f);
    c1 = [c1[0] + nx * 2 * bl, c1[1] + ny * 2 * bl];
    c2 = [c2[0] - nx * 2 * br, c2[1] - ny * 2 * br];
    var Ra = f2(ra), Rb = f2(rb);
    return 'M' + pt(A1) + 'Q' + pt(c1) + ' ' + pt(B1) +
      'A' + Rb + ' ' + Rb + ' 0 ' + (s < 0 ? 1 : 0) + ' 0 ' + pt(B2) +
      'Q' + pt(c2) + ' ' + pt(A2) +
      'A' + Ra + ' ' + Ra + ' 0 ' + (s > 0 ? 1 : 0) + ' 0 ' + pt(A1) + 'Z';
  }
  // Closed Catmull-Rom spline through svg points: per segment [c1x, c1y, c2x, c2y, x, y]
  function spline(P) {
    var n = P.length, out = [];
    for (var i = 0; i < n; i++) {
      var p0 = P[(i - 1 + n) % n], p1 = P[i], p2 = P[(i + 1) % n], p3 = P[(i + 2) % n];
      out.push([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
        p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]]);
    }
    return out;
  }
  // the C commands of the spline from point i forward to point j (wrapping); i === j gives the full loop
  function run(S, i, j) {
    var n = S.length, s = '', k = i;
    do {
      var g = S[k];
      s += 'C' + f2(g[0]) + ' ' + f2(g[1]) + ' ' + f2(g[2]) + ' ' + f2(g[3]) + ' ' + f2(g[4]) + ' ' + f2(g[5]);
      k = (k + 1) % n;
    } while (k !== j);
    return s;
  }

  // ------------------------------------------------------------------------------------------ the body
  // Half-depths of the torso (figure units) from the hip (t 0) to the chest point (t 1), front / back.
  var TK = 8;
  var FRONT = [9.2, 9.4, 9.2, 8.9, 9.2, 10.6, 11.8, 12.0, 10.2];
  var BACK = [10.6, 11.0, 10.0, 8.6, 8.4, 9.2, 10.2, 10.4, 9.0];
  var I_TT = TK + 2;                               // index of the top of the torso outline
  function iB(k) { return 2 * TK + 4 - k; }        // index of the back point k

  function torsoParts(J, X) {
    var R = X.r, h = J.hip, c = J.spineCtrl, e = J.chest;
    var Fp = [], Bp = [], Sp = [], T0, N0, T1, N1;
    for (var i = 0; i <= TK; i++) {
      var t = i / TK, p = quad(h, c, e, t);
      var tg = unit([2 * (1 - t) * (c[0] - h[0]) + 2 * t * (e[0] - c[0]), 2 * (1 - t) * (c[1] - h[1]) + 2 * t * (e[1] - c[1])]);
      if (tg[0] === 0 && tg[1] === 0) tg = dir(J.torsoDeg);
      var nf = [tg[1], -tg[0]];                     // the front: clockwise of the hip->chest direction
      var wf = FRONT[i] * R + (i >= 4 ? X.breath * (i - 3) / 5 : 0), wb = BACK[i] * R;
      Fp.push(add(p, mul(nf, wf)));
      Bp.push(sub(p, mul(nf, wb)));
      Sp.push(p);
      if (i === 0) { T0 = tg; N0 = nf; }
      if (i === TK) { T1 = tg; N1 = nf; }
    }
    var W = [];
    for (i = 0; i <= TK; i++) W.push(Fp[i]);
    W.push(add(e, add(mul(T1, 3.6 * R), mul(N1, 6.6 * R))));     // top front
    W.push(add(e, add(mul(T1, 5.4 * R), mul(N1, 0.2 * R))));     // top
    W.push(add(e, add(mul(T1, 3.6 * R), mul(N1, -5.8 * R))));    // top back
    for (i = TK; i >= 0; i--) W.push(Bp[i]);
    W.push(add(h, add(mul(T0, -4.8 * R), mul(N0, -7.6 * R))));   // seat
    W.push(add(h, add(mul(T0, -7.6 * R), mul(N0, -0.6 * R))));   // bottom
    W.push(add(h, add(mul(T0, -4.6 * R), mul(N0, 6.0 * R))));    // groin
    var P = W.map(sv), S = spline(P), items = [];
    var M = function (k) { return 'M' + pt(P[k]); };
    var L = function (p) { return 'L' + pt(sv(p)); };
    items.push({ k: 'tt', c: 'cf-b', d: M(0) + run(S, 0, 0) + 'Z' });
    var foc = X.focus;
    if (foc.hips) items.push({ k: 'th', c: 'cf-k', d: M(iB(2)) + run(S, iB(2), 2) + 'Z' });
    if (foc.core) items.push({ k: 'tc', c: 'cf-k', d: M(1) + run(S, 1, 5) + 'L' + pt(P[iB(5)]) + run(S, iB(5), iB(1)) + 'Z' });
    if (foc.chest) {
      var dc = M(4) + run(S, 4, I_TT);
      for (i = TK; i >= 4; i--) dc += L(Sp[i]);
      items.push({ k: 'tp', c: 'cf-k', d: dc + 'Z' });
    }
    if (foc.back) {
      var db = M(I_TT) + run(S, I_TT, iB(3));
      for (i = 3; i <= TK; i++) db += L(Sp[i]);
      items.push({ k: 'tb', c: 'cf-k', d: db + 'Z' });
    }
    // neck, head, nose and eye
    var HR = 10.5 * X.rh;
    items.push({ k: 'tn', c: 'cf-b', d: capsule(e, polar(e, J.headDeg, 13), 4.7 * R, 4.2 * R, 0, 0, 0.5) });
    items.push({ k: 'hd', c: 'cf-b', d: circleD(J.head, HR) });
    var fd = J.faceDeg, hc = J.head;
    var n0 = polar(hc, fd + 10, HR - 0.8), n1 = polar(hc, fd - 30, HR - 0.8), tip = polar(hc, fd - 14, HR + 2.3);
    var nc = polar(hc, fd - 3, HR + 1.8);
    items.push({ k: 'hn', c: 'cf-b', d: 'M' + pt(sv(n0)) + 'Q' + pt(sv(nc)) + ' ' + pt(sv(tip)) + 'L' + pt(sv(n1)) + 'Z' });
    if (!X.thumb) items.push({ k: 'he', c: 'cf-e', d: circleD(polar(hc, fd + 30, HR * 0.6), 1.35), nocut: true });
    return { k: 'T', items: items };
  }

  function nearGrip(p, grips) {
    for (var i = 0; i < grips.length; i++) if (dist(p, grips[i]) < 1.6) return true;
    return false;
  }

  function armGroup(key, L, far, X) {
    var R = X.r, foc = X.focus, cB = far ? 'cf-f' : 'cf-b', cK = far ? 'cf-kf' : 'cf-k';
    var items = [], wrist, handD;
    var fd = unit(sub(L.end, L.mid)), hd = dir(L.handDeg);
    if (nearGrip(L.end, X.grips)) {
      wrist = L.end;
      handD = circleD(L.end, 4.1 * R);              // a fist around the bar / handle
    } else {
      // the back of the hand sits away from the palm: shift the mitten off the support it presses on
      var dp = fd[0] * hd[0] + fd[1] * hd[1], palm = [fd[0] - dp * hd[0], fd[1] - dp * hd[1]];
      var off = mul(palm, -2.4 * R);
      wrist = add(L.end, add(off, mul(hd, -2.2)));
      handD = capsule(add(L.end, add(off, mul(hd, -1.4))), add(L.tip, add(off, mul(hd, -1.8 * R))), 2.6 * R, 1.8 * R, 0.25, 0.25, 0.5);
    }
    var armC = foc.arms ? cK : cB;
    items.push({ k: key + 'u', c: armC, d: capsule(L.root, L.mid, 5.1 * R, 3.7 * R, 0.6 * R, 0.6 * R, 0.45) });
    if (foc.shoulders) items.push({ k: key + 's', c: cK, d: capsule(L.root, lerp(L.root, L.mid, 0.4), 6.0 * R, 4.6 * R, 0, 0, 0.5) });
    items.push({ k: key + 'f', c: armC, d: capsule(L.mid, wrist, 3.9 * R, 2.6 * R, 0.7 * R, 0.7 * R, 0.3) });
    if (foc.wrists) items.push({ k: key + 'w', c: cK, d: capsule(lerp(L.mid, wrist, 0.74), wrist, 3.2 * R, 2.9 * R, 0, 0, 0.5) });
    items.push({ k: key + 'h', c: foc.wrists ? cK : cB, d: handD });
    return { k: key, items: items };
  }

  // wedge foot in foot-local units: x along the foot (heel -> toe), y up from the sole side; ankle at 0
  var FOOT = [['M', 3.0, 2.6], ['L', -2.6, 2.6], ['Q', -5.3, 1.0, -5.0, -3.8], ['Q', -5.0, -7.0, -2.2, -7.0],
    ['L', 13.4, -7.0], ['Q', 15.0, -7.0, 15.0, -5.6], ['Q', 15.0, -4.0, 13.2, -3.7], ['Q', 6.5, -2.6, 3.0, 2.6]];
  function footD(ankle, toeDeg) {
    var u = dir(toeDeg), v = dir(toeDeg + 90), s = '';
    var P = function (x, y) { return pt(sv([ankle[0] + u[0] * x + v[0] * y, ankle[1] + u[1] * x + v[1] * y])); };
    for (var i = 0; i < FOOT.length; i++) {
      var c = FOOT[i];
      s += c[0] + P(c[1], c[2]) + (c.length > 3 ? ' ' + P(c[3], c[4]) : '');
    }
    return s + 'Z';
  }

  function legGroup(key, L, far, J, X) {
    var R = X.r, foc = X.focus, cB = far ? 'cf-f' : 'cf-b', cK = far ? 'cf-kf' : 'cf-k';
    var items = [], legC = foc.legs ? cK : cB;
    // calf on the side away from the toes (or away from the body's front when the toes are pointed)
    var sd = unit(sub(L.end, L.mid)), td = dir(L.toeDeg);
    var dp = sd[0] * td[0] + sd[1] * td[1], fr = [td[0] - dp * sd[0], td[1] - dp * sd[1]];
    if (Math.sqrt(fr[0] * fr[0] + fr[1] * fr[1]) < 0.3) {
      var F = J.front, q = F[0] * sd[0] + F[1] * sd[1];
      fr = [F[0] - q * sd[0], F[1] - q * sd[1]];
    }
    // left of mid->end in svg space is the world clockwise side: (sd.y, -sd.x) in world
    var leftW = [sd[1], -sd[0]], calfLeft = (fr[0] * leftW[0] + fr[1] * leftW[1]) < 0;
    var cb = 1.7 * R, fb = 0.35 * R;
    items.push({ k: key + 't', c: legC, d: capsule(L.root, L.mid, 7.3 * R, 4.8 * R, 0.9 * R, 0.9 * R, 0.42) });
    if (foc.hips && !far) items.push({ k: key + 'p', c: 'cf-k', d: capsule(L.root, lerp(L.root, L.mid, 0.34), 8.3 * R, 7.0 * R, 0, 0, 0.5) });
    items.push({ k: key + 's', c: legC, d: capsule(L.mid, L.end, 4.8 * R, 2.9 * R, calfLeft ? cb : fb, calfLeft ? fb : cb, 0.3) });
    items.push({ k: key + 'f', c: cB, d: footD(L.end, L.toeDeg) });
    return { k: key, items: items };
  }

  function bodyGroups(J, X) {
    return [legGroup('lF', J.legFar, true, J, X), armGroup('aF', J.armFar, true, X), torsoParts(J, X),
      legGroup('lN', J.legNear, false, J, X), armGroup('aN', J.armNear, false, X)];
  }

  // ----------------------------------------------------------------------------------- render context
  function context(spec, thumb, focusOn) {
    var focus = {};
    if (focusOn) for (var i = 0; i < spec.focus.length; i++) focus[spec.focus[i]] = true;
    var grips = [];
    spec.props.forEach(function (p) {
      if (p.type === 'bar') grips.push([p.at[0], p.at[1]]);
      else if (p.type === 'parallettes') grips.push([p.x, p.h]);
    });
    return { thumb: !!thumb, r: thumb ? 1.22 : 1, rh: thumb ? 1.06 : 1, focus: focus, grips: grips, breath: 0 };
  }

  // how far (units) the pose is from frame 0, for the ghost
  function away(J, J0) {
    var keys = ['hip', 'chest', 'head'], m = 0, i;
    for (i = 0; i < keys.length; i++) m = Math.max(m, dist(J[keys[i]], J0[keys[i]]));
    var limbs = ['armNear', 'armFar', 'legNear', 'legFar'];
    for (i = 0; i < limbs.length; i++) {
      m = Math.max(m, dist(J[limbs[i]].mid, J0[limbs[i]].mid), dist(J[limbs[i]].end, J0[limbs[i]].end));
    }
    return m;
  }
  function ghostOpacity(a) { return a < 0.6 ? 0 : Math.round(Math.min(1, (a - 0.6) / 6) * 0.09 * 1000) / 1000; }

  // ---------------------------------------------------------------------------------- props and guides
  function rectD(x0, y0, x1, y1) {
    var a = sv([Math.min(x0, x1), Math.max(y0, y1)]);
    return '<rect x="' + f2(a[0]) + '" y="' + f2(a[1]) + '" width="' + f2(Math.abs(x1 - x0)) + '" height="' + f2(Math.abs(y1 - y0)) + '"';
  }
  function propsBack(spec, view, D) {
    var o = [], top = Math.max(view.y + view.h, D.wallH) + 400;
    spec.props.forEach(function (p) {
      switch (p.type) {
        case 'wall':
          var wx = p.side === 'left' ? p.x - D.wallT : p.x + D.wallT;
          o.push(rectD(p.x, 0, wx, top) + ' class="cf-p"/>');
          o.push('<line x1="' + f2(p.x) + '" y1="0" x2="' + f2(p.x) + '" y2="' + f2(-top) + '" class="cf-pl" vector-effect="non-scaling-stroke"/>');
          break;
        case 'box':
          o.push(rectD(p.x, 0, p.x + p.w, p.h) + ' rx="1.5" class="cf-p"/>');
          o.push('<line x1="' + f2(p.x + 1) + '" y1="' + f2(-p.h) + '" x2="' + f2(p.x + p.w - 1) + '" y2="' + f2(-p.h) + '" class="cf-pl" vector-effect="non-scaling-stroke"/>');
          break;
        case 'chair':
          o.push(rectD(p.x + 2, 0, p.x + 4.6, p.h - 2) + ' class="cf-pd"/>');
          o.push(rectD(p.x + p.w - 4.6, 0, p.x + p.w - 2, p.h - 2) + ' class="cf-pd"/>');
          if (p.back) {
            var bx = p.back === 'left' ? p.x + 0.5 : p.x + p.w - 3.5;
            o.push(rectD(bx, p.h - 1, bx + 3, p.h + D.chairBack) + ' rx="1.5" class="cf-pd"/>');
          }
          o.push(rectD(p.x, p.h - 3.4, p.x + p.w, p.h) + ' rx="1.2" class="cf-pd"/>');
          break;
        case 'table':
          o.push(rectD(p.x + 3, 0, p.x + 5.6, p.h - 2) + ' class="cf-pd"/>');
          o.push(rectD(p.x + p.w - 5.6, 0, p.x + p.w - 3, p.h - 2) + ' class="cf-pd"/>');
          o.push(rectD(p.x, p.h - 3.6, p.x + p.w, p.h) + ' rx="1.2" class="cf-pd"/>');
          break;
        case 'parallettes':
          o.push(rectD(p.x - 1.4, 0, p.x + 1.4, p.h) + ' class="cf-pd"/>');
          o.push(rectD(p.x - D.paraBase / 2, 0, p.x + D.paraBase / 2, 2.2) + ' rx="1.1" class="cf-pd"/>');
          break;
        case 'mat':
          o.push(rectD(p.x, 0, p.x + p.w, D.matH) + ' rx="1.25" class="cf-p"/>');
          break;
        case 'doorframe':
          o.push(rectD(p.x - D.doorT / 2, 0, p.x + D.doorT / 2, D.doorH) + ' rx="1" class="cf-p"/>');
          break;
      }
    });
    return o.join('');
  }
  // handles drawn over the hands, so a fist visibly closes around them
  function propsFront(spec, D) {
    var o = [];
    spec.props.forEach(function (p) {
      if (p.type === 'bar') o.push('<path d="' + circleD(p.at, D.barR) + '" class="cf-pd cf-hl" vector-effect="non-scaling-stroke"/>');
      else if (p.type === 'parallettes') o.push('<path d="' + circleD([p.x, p.h], D.barR) + '" class="cf-pd cf-hl" vector-effect="non-scaling-stroke"/>');
    });
    return o.join('');
  }
  function guideLines(spec, fs) {
    var o = [];
    spec.guides.forEach(function (g) {
      if (g.type === 'vline') o.push('<line x1="' + f2(g.x) + '" y1="' + f2(-g.y0) + '" x2="' + f2(g.x) + '" y2="' + f2(-g.y1) + '" class="cf-gl" vector-effect="non-scaling-stroke"/>');
      else if (g.type === 'hline') o.push('<line x1="' + f2(g.x0) + '" y1="' + f2(-g.y) + '" x2="' + f2(g.x1) + '" y2="' + f2(-g.y) + '" class="cf-gl" vector-effect="non-scaling-stroke"/>');
      else if (g.type === 'arrow') {
        var a = sv(g.from), b = sv(g.to), dx = b[0] - a[0], dy = b[1] - a[1], l = Math.sqrt(dx * dx + dy * dy) || 1;
        var ux = dx / l, uy = dy / l, h = Math.min(fs * 0.9, l * 0.5), w = h * 0.5;
        o.push('<line x1="' + f2(a[0]) + '" y1="' + f2(a[1]) + '" x2="' + f2(b[0] - ux * h * 0.7) + '" y2="' + f2(b[1] - uy * h * 0.7) + '" class="cf-ga" vector-effect="non-scaling-stroke"/>');
        o.push('<path d="M' + pt(b) + 'L' + pt([b[0] - ux * h - uy * w, b[1] - uy * h + ux * w]) + 'L' + pt([b[0] - ux * h + uy * w, b[1] - uy * h - ux * w]) + 'Z" class="cf-gh"/>');
      }
    });
    return o.join('');
  }
  // text is placed outside the mirrored group, at mirrored positions, so it always reads left to right
  function guideTexts(spec, view, fs) {
    var o = [], flip = spec.flip, x0 = view.x, x1 = view.x + view.w, yTop = -(view.y + view.h), yBot = -view.y;
    var put = function (x, y, anchor, s) {
      var w = String(s).length * fs * 0.53;
      if (flip) { x = 2 * view.x + view.w - x; anchor = anchor === 'start' ? 'end' : (anchor === 'end' ? 'start' : anchor); }
      var before = anchor === 'start' ? 0 : (anchor === 'end' ? w : w / 2);
      x = clamp(x, x0 + fs * 0.4 + before, x1 - fs * 0.4 - (w - before));
      y = clamp(y, yTop + fs * 1.1, yBot - fs * 0.3);
      o.push('<text x="' + f2(x) + '" y="' + f2(y) + '" text-anchor="' + anchor + '" font-size="' + f2(fs) + '" stroke-width="' + f2(fs * 0.36) + '" class="cf-gt">' + esc(s) + '</text>');
    };
    spec.guides.forEach(function (g) {
      if (g.type === 'vline' && g.label) put(g.x, -Math.max(g.y0, g.y1) - fs * 0.55, 'middle', g.label);
      else if (g.type === 'hline' && g.label) put((g.x0 + g.x1) / 2, -g.y - fs * 0.45, 'middle', g.label);
      else if (g.type === 'label') put(g.at[0], -g.at[1] + fs * 0.35, 'middle', g.text);
    });
    return o.join('');
  }

  // --------------------------------------------------------------------------------------- the markup
  function groupMarkup(G, live, cutW) {
    var cut = G.items.filter(function (it) { return !it.nocut; }).map(function (it) { return it.d; }).join('');
    var s = '<path' + (live ? ' data-k="c' + G.k + '"' : '') + ' d="' + cut + '" class="cf-c" stroke-width="' + cutW + '" vector-effect="non-scaling-stroke"/>';
    for (var i = 0; i < G.items.length; i++) {
      var it = G.items[i];
      s += '<path' + (live ? ' data-k="' + it.k + '"' : '') + ' d="' + it.d + '" class="' + it.c + '"/>';
    }
    return s;
  }
  function ghostMarkup(J0, X, op, live) {
    var GX = { thumb: true, r: X.r, rh: X.rh, focus: {}, grips: X.grips, breath: 0 };
    var s = '<g class="cf-gg" opacity="' + op + '"' + (live ? ' data-k="ghost"' : '') + '>';
    bodyGroups(J0, GX).forEach(function (G) { G.items.forEach(function (it) { s += '<path d="' + it.d + '"/>'; }); });
    return s + '</g>';
  }
  function fontSize(view) { return clamp(Math.max(view.w, view.h) * 0.034, 5, 9); }

  function svgMarkup(spec, J, X, view, o) {
    var D = core().DIMS, fs = fontSize(view);
    var vb = f2(view.x) + ' ' + f2(-(view.y + view.h)) + ' ' + f2(view.w) + ' ' + f2(view.h);
    var aria = o.title ? ' role="img" aria-label="' + esc(o.title) + '"' : ' aria-hidden="true"';
    var s = '<svg xmlns="' + SVGNS + '" class="cf-svg' + (X.thumb ? ' cf-thumb' : '') + '" viewBox="' + vb +
      '" width="100%" preserveAspectRatio="xMidYMid meet" focusable="false"' + aria + '>';
    s += '<rect x="' + f2(view.x - 2000) + '" y="' + f2(-(view.y + view.h) - 2000) + '" width="' + f2(view.w + 4000) + '" height="' + f2(view.h + 4000) + '" class="cf-bg"/>';
    if (spec.flip) s += '<g transform="matrix(-1 0 0 1 ' + f2(2 * view.x + view.w) + ' 0)">';
    s += propsBack(spec, view, D);
    if (view.floor !== false) s += '<line x1="' + f2(view.x - 2000) + '" y1="0" x2="' + f2(view.x + view.w + 2000) + '" y2="0" class="cf-fl" vector-effect="non-scaling-stroke"/>';
    if (!X.thumb) s += guideLines(spec, fs);
    if (o.ghost) s += ghostMarkup(o.ghost, X, o.ghostOp, o.live);
    var cutW = X.thumb ? '1.3' : '2.6';
    bodyGroups(J, X).forEach(function (G) { s += groupMarkup(G, o.live, cutW); });
    s += propsFront(spec, D);
    if (spec.flip) s += '</g>';
    if (!X.thumb) s += guideTexts(spec, view, fs);
    return s + '</svg>';
  }

  // Thumbnail framing: a SQUARE box around the body's own extent at this position, plus the prop the hands
  // or feet touch (bar, parallette handle, the top of a chair / box / table, a wall face), with 8 % padding.
  // The floor is framed only when the lowest body point is within 25 units of it; otherwise the floor
  // line is left out (floor: false), so hanging moves are framed on the body, not on the empty air below.
  function thumbView(spec, J, X) {
    var C = core(), D = C.DIMS, R = X.r, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    var take = function (p, r) {
      r = r || 0;
      if (p[0] - r < x0) x0 = p[0] - r;
      if (p[0] + r > x1) x1 = p[0] + r;
      if (p[1] - r < y0) y0 = p[1] - r;
      if (p[1] + r > y1) y1 = p[1] + r;
    };
    // the body's own extent (radii follow the drawn shapes: torso half-depth, head + nose, limb ends)
    take(J.hip, 11 * R); take(J.chest, 13 * R); take(J.head, 10.5 * X.rh + 2.5);
    var hands = [], feet = [];
    ['armNear', 'armFar', 'legNear', 'legFar'].forEach(function (n) {
      var L = J[n];
      take(L.mid, 6 * R); take(L.end, 4 * R);
      if (L.tip) { take(L.tip, 2.5 * R); hands.push(L.end, L.tip); } else { take(L.toe, 2.5 * R); take(L.heel, 2.5 * R); feet.push(L.end, L.toe, L.heel); }
    });
    var lowest = y0, contacts = hands.concat(feet);
    var touches = function (test) { for (var i = 0; i < contacts.length; i++) if (test(contacts[i])) return true; return false; };
    spec.props.forEach(function (p) {
      if (!C.propBox(p)) return;
      if (p.type === 'bar' || p.type === 'parallettes') {
        var hc = p.type === 'bar' ? p.at : [p.x, p.h];
        if (touches(function (q) { return dist(q, hc) < 8; })) take(hc, D.barR + 1);
      } else if (p.type === 'chair' || p.type === 'box' || p.type === 'table') {
        if (touches(function (q) { return q[0] > p.x - 4 && q[0] < p.x + p.w + 4 && q[1] > p.h - 3 && q[1] < p.h + 12; })) {
          take([p.x, p.h - 3.6], 0); take([p.x + p.w, p.h], 0);
        }
      } else if (p.type === 'wall' || p.type === 'doorframe') {
        var wx0 = p.type === 'wall' ? (p.side === 'left' ? p.x - 4 : p.x) : p.x - D.doorT / 2;
        var wx1 = p.type === 'wall' ? (p.side === 'left' ? p.x : p.x + 4) : p.x + D.doorT / 2;
        contacts.forEach(function (q) {
          if (q[0] > wx0 - 6 && q[0] < wx1 + 6) { take([wx0, q[1]], 0); take([wx1, q[1]], 0); }
        });
      }
    });
    var floor = lowest <= 25;
    if (floor) take([(x0 + x1) / 2, -1.5], 0);
    var side = Math.max(x1 - x0, y1 - y0, 40), S = side * 1.16;
    return { x: (x0 + x1) / 2 - S / 2, y: (y0 + y1) / 2 - S / 2, w: S, h: S, floor: floor };
  }

  // ------------------------------------------------------------------------------------------- styles
  var CSS = [
    // the root's fill:none is what an unset --fig-bg falls back to (a var() without a literal fallback
    // computes to the inherited value), so the background stays transparent without a literal in a chain
    '.cf-svg{display:block;overflow:hidden;fill:none}',
    '.cf-svg .cf-bg{fill:var(--fig-bg)}',
    '.cf-svg .cf-b{fill:var(--fig-body,var(--text,#dde5f8))}',
    '.cf-svg .cf-f{fill:var(--fig-far,var(--t2,#7a88a8))}',
    '.cf-svg .cf-k,.cf-svg .cf-kf{fill:var(--fig-focus,var(--accent,#c8ff47))}',
    '@supports (color:color-mix(in srgb,red 50%,blue)){.cf-svg .cf-kf{fill:color-mix(in srgb,var(--fig-focus,var(--accent,#c8ff47)) 58%,var(--fig-far,var(--t2,#7a88a8)))}}',
    '.cf-svg .cf-c{fill:none;stroke:var(--fig-bg,var(--s1,#0c0e18));stroke-linejoin:round;stroke-linecap:round}',
    '.cf-svg .cf-e{fill:var(--fig-bg,var(--s1,#0c0e18))}',
    '.cf-svg .cf-gg{fill:var(--fig-guide,var(--t2,#7a88a8))}',
    // the same alpha reads much stronger as a dark tint on a light card: Dawn gets a lower ghost strength
    '[data-theme="dawn"] .cf-svg .cf-gg{fill-opacity:.55}',
    '.cf-svg .cf-fl{fill:none;stroke:var(--fig-floor,var(--t3,#384060));stroke-width:1.6px;stroke-linecap:round}',
    '.cf-svg .cf-p{fill:var(--fig-prop,var(--t3,#384060));fill-opacity:.34}',
    '.cf-svg .cf-pd{fill:var(--fig-prop,var(--t3,#384060))}',
    '.cf-svg .cf-hl{stroke:var(--fig-bg,var(--s1,#0c0e18));stroke-width:1px}',
    '.cf-svg .cf-pl{fill:none;stroke:var(--fig-prop,var(--t3,#384060));stroke-width:1.5px;stroke-linecap:round}',
    '.cf-svg .cf-gl{fill:none;stroke:var(--fig-guide,var(--t2,#7a88a8));stroke-width:1px;stroke-dasharray:4 3;stroke-opacity:.8}',
    '.cf-svg .cf-ga{fill:none;stroke:var(--fig-guide,var(--t2,#7a88a8));stroke-width:1.2px;stroke-linecap:round}',
    '.cf-svg .cf-gh{fill:var(--fig-guide,var(--t2,#7a88a8))}',
    ".cf-svg .cf-gt{fill:var(--fig-guide,var(--t2,#7a88a8));font-family:'Outfit',system-ui,sans-serif;font-weight:500;paint-order:stroke;stroke:var(--fig-bg,var(--s1,#0c0e18));stroke-linejoin:round}",
    '.cf-thumb .cf-fl{stroke-width:1.2px}',
    ".cf-root{display:flex;flex-direction:column;gap:6px;min-width:0;font-family:'Outfit',system-ui,sans-serif;color:var(--text,#dde5f8)}",
    '.cf-stage{min-width:0}',
    '.cf-stage .cf-svg{width:100%;height:auto;max-height:420px}',
    // fixed height for two lines: a long label wraps (and shrinks a step if two lines are not enough)
    '.cf-label{box-sizing:border-box;height:34px;display:flex;align-items:center;justify-content:center;padding:0 4px;line-height:17px;font-size:13px;font-weight:600;letter-spacing:.01em;text-align:center;white-space:normal;overflow-wrap:anywhere;overflow:hidden;color:var(--text,#dde5f8)}',
    '.cf-label.cf-long{line-height:14px;font-size:11.5px}',
    '.cf-bar{display:flex;align-items:center;gap:6px;min-width:0}',
    ".cf-btn{flex:0 0 auto;box-sizing:border-box;min-width:40px;height:40px;margin:0;padding:0 9px;border:1px solid var(--border,rgba(255,255,255,.06));border-radius:12px;background:var(--s2,#10131e);color:var(--text,#dde5f8);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font:600 13px/1 'Outfit',system-ui,sans-serif;-webkit-tap-highlight-color:transparent}",
    '.cf-btn svg{width:18px;height:18px;display:block;fill:currentColor}',
    '.cf-btn:focus-visible{outline:2px solid var(--accent,#c8ff47);outline-offset:2px}',
    '.cf-btn:active{transform:scale(.96)}',
    '.cf-play{min-width:46px;background:var(--accent,#c8ff47);color:var(--bg,#06070d);border-color:transparent}',
    '.cf-play .cf-i-pause,.cf-play.cf-on .cf-i-play{display:none}',
    '.cf-play.cf-on .cf-i-pause{display:block}',
    '.cf-slow{color:var(--t2,#7a88a8);font-variant-numeric:tabular-nums}',
    '.cf-slow[aria-pressed="true"]{color:var(--accent,#c8ff47);border-color:var(--accent,#c8ff47);background:var(--accent-d,rgba(200,255,71,.12))}',
    '.cf-track{position:relative;flex:1 1 auto;min-width:32px;height:4px;margin:0 4px;border-radius:2px;background:var(--s3,#171c29)}',
    '.cf-fill{position:absolute;left:0;top:0;width:100%;height:100%;border-radius:2px;background:var(--accent,#c8ff47);transform-origin:0 50%;transform:scaleX(0)}',
    '.cf-tick{position:absolute;top:-3px;width:2px;height:10px;margin-left:-1px;border-radius:1px;background:var(--t2,#7a88a8);opacity:.7}'
  ].join('\n');
  function injectStyle() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.head.querySelector('style[data-cf]')) return;
    var st = document.createElement('style');
    st.setAttribute('data-cf', VERSION);
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ---------------------------------------------------------------------------------------- public API
  function has(id) { var C = core(); return !!(C && typeof id === 'string' && C.has(id)); }

  function still(id, opts) {
    if (!has(id)) return '';
    injectStyle();
    opts = opts || {};
    var C = core(), spec = C.get(id);
    var at = isNum(opts.at) ? clamp(opts.at, 0, 1) : spec.still;
    var X = context(spec, opts.thumb, opts.focus !== false);
    var J = C.sample(id, at).joints;
    var view = X.thumb ? thumbView(spec, J, X) : spec.view;
    var o = { title: typeof opts.title === 'string' && opts.title ? opts.title : '', live: false };
    if (!X.thumb) {
      var J0 = C.solve(spec.frames[0].pose), op = ghostOpacity(away(J, J0));
      if (op > 0) { o.ghost = J0; o.ghostOp = op; }
    }
    return svgMarkup(spec, J, X, view, o);
  }

  // step frames: frame times except at 1 and except pauses that repeat the previous frame and label
  function stepTimes(spec) {
    var out = [], fr = spec.frames;
    for (var i = 0; i < fr.length; i++) {
      if (fr[i].at >= 1) continue;
      if (i > 0) {
        var own = isNum(fr[i].same) ? fr[i].same : i, prev = isNum(fr[i - 1].same) ? fr[i - 1].same : i - 1;
        if (own === prev && fr[i].label === fr[i - 1].label) continue;
      }
      if (!out.length || fr[i].at - out[out.length - 1] > 1e-6) out.push(fr[i].at);
    }
    return out.length ? out : [0];
  }

  // one rAF loop shared by every running instance
  var running = new Set(), rafId = 0;
  function tick(ts) {
    rafId = 0;
    // one instance that throws must not stop the loop for the others: report it asynchronously
    running.forEach(function (c) { try { c(ts); } catch (e) { setTimeout(function () { throw e; }); } });
    if (running.size) rafId = window.requestAnimationFrame(tick);
  }
  function wake() { if (!rafId && running.size) rafId = window.requestAnimationFrame(tick); }

  var instances = new WeakMap();
  var ICON = {
    play: '<svg class="cf-i-play" viewBox="0 0 20 20" aria-hidden="true"><path d="M6.5 3.8v12.4c0 .8.9 1.3 1.6.8l9-6.2c.6-.4.6-1.2 0-1.6l-9-6.2c-.7-.5-1.6 0-1.6.8z"/></svg>',
    pause: '<svg class="cf-i-pause" viewBox="0 0 20 20" aria-hidden="true"><rect x="5" y="4" width="3.4" height="12" rx="1"/><rect x="11.6" y="4" width="3.4" height="12" rx="1"/></svg>',
    prev: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="4.5" width="2.4" height="11" rx="1"/><path d="M16 5.2v9.6c0 .7-.8 1.1-1.4.7l-6.6-4.8c-.5-.4-.5-1.1 0-1.4l6.6-4.8c.6-.4 1.4 0 1.4.7z"/></svg>',
    next: '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="13.6" y="4.5" width="2.4" height="11" rx="1"/><path d="M4 5.2v9.6c0 .7.8 1.1 1.4.7l6.6-4.8c.5-.4.5-1.1 0-1.4L5.4 4.5C4.8 4.1 4 4.5 4 5.2z"/></svg>'
  };

  function mount(el, id, opts) {
    if (!el || el.nodeType !== 1) return null;
    var prev = instances.get(el);
    if (prev) prev.destroy();
    if (!has(id)) return null;
    injectStyle();
    opts = opts || {};
    var C = core(), spec = C.get(id);
    var mql = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    var reduce = !!(mql && mql.matches), heldByReduce = false;
    var autoplay = opts.autoplay !== false && !reduce;
    var withControls = opts.controls !== false, loop = opts.loop !== false;
    var speed = clamp(isNum(opts.speed) ? opts.speed : 1, 0.25, 2);
    var X = context(spec, false, true), steps = stepTimes(spec);
    var J0 = C.solve(spec.frames[0].pose);
    var t = autoplay ? 0 : spec.still, playing = false, destroyed = false;
    var onScreen = typeof IntersectionObserver !== 'function', pageVisible = !document.hidden, active = false, lastTs = null, breathT = 0;
    var handlers = { frame: [], state: [] };

    // DOM: the figure markup is the still's, with data-k on every node that changes per frame
    var first = C.sample(id, t);
    var html = '<div class="cf-root"><div class="cf-stage">' +
      svgMarkup(spec, first.joints, X, spec.view, { live: true, ghost: J0, ghostOp: ghostOpacity(away(first.joints, J0)), title: '' }) + '</div>';
    if (withControls) {
      html += '<div class="cf-label"></div><div class="cf-bar">' +
        '<button type="button" class="cf-btn cf-prev" aria-label="Previous key frame">' + ICON.prev + '</button>' +
        '<button type="button" class="cf-btn cf-play" aria-label="Play">' + ICON.play + ICON.pause + '</button>' +
        '<button type="button" class="cf-btn cf-next" aria-label="Next key frame">' + ICON.next + '</button>' +
        '<div class="cf-track" aria-hidden="true"><div class="cf-fill"></div>' +
        steps.map(function (a) { return '<span class="cf-tick" style="left:' + f2(a * 100) + '%"></span>'; }).join('') + '</div>' +
        '<button type="button" class="cf-btn cf-slow" aria-pressed="false" aria-label="Slow motion">0.5×</button></div>';
    }
    el.innerHTML = html + '</div>';
    var root = el.firstChild;
    var nodes = {}, last = {};
    Array.prototype.forEach.call(root.querySelectorAll('[data-k]'), function (n) {
      var k = n.getAttribute('data-k');
      nodes[k] = n;
      last[k] = k === 'ghost' ? n.getAttribute('opacity') : n.getAttribute('d');
    });
    var q = function (sel) { return root.querySelector(sel); };
    var ui = withControls ? { label: q('.cf-label'), play: q('.cf-play'), slow: q('.cf-slow'), fill: q('.cf-fill') } : null;
    var lastLabel = null, lastFill = null;

    function setAttr(k, name, v) {
      if (last[k] !== v) { last[k] = v; nodes[k].setAttribute(name, v); }
    }
    function emit(type, data) {
      var list = handlers[type].slice();
      for (var i = 0; i < list.length; i++) { try { list[i](data); } catch (e) { setTimeout(function () { throw e; }); } }
    }
    function draw(live) {
      if (destroyed) return;
      var smp = C.sample(id, t);
      X.breath = live && spec.hold ? 0.45 * (1 - Math.cos(TAU * breathT / 4.2)) : 0;
      bodyGroups(smp.joints, X).forEach(function (G) {
        var cut = '';
        G.items.forEach(function (it) { if (!it.nocut) cut += it.d; setAttr(it.k, 'd', it.d); });
        setAttr('c' + G.k, 'd', cut);
      });
      setAttr('ghost', 'opacity', String(ghostOpacity(away(smp.joints, J0))));
      if (ui) {
        if (smp.label !== lastLabel) {
          lastLabel = smp.label;
          ui.label.textContent = smp.label;
          // more than two lines at the normal size: one step smaller (read only when the label changes)
          ui.label.classList.remove('cf-long');
          if (ui.label.scrollHeight > ui.label.clientHeight + 1) ui.label.classList.add('cf-long');
        }
        var fv = 'scaleX(' + (Math.round(t * 10000) / 10000) + ')';
        if (fv !== lastFill) { lastFill = fv; ui.fill.style.transform = fv; }
      }
      emit('frame', { t: t, label: smp.label, index: smp.index });
    }
    function frame(ts) {
      if (lastTs === null) { lastTs = ts; return; }
      var dt = Math.min(Math.max(ts - lastTs, 0), 200) / 1000;
      lastTs = ts;
      breathT += dt;
      t += dt * speed / spec.duration;
      if (t >= 1) {
        if (loop) t -= Math.floor(t);
        else { t = 1; draw(false); setPlaying(false); return; }
      }
      draw(true);
    }
    function sync() {
      var want = playing && onScreen && pageVisible && !destroyed;
      if (want === active) return;
      active = want;
      if (want) { lastTs = null; running.add(frame); wake(); } else running.delete(frame);
    }
    function setPlaying(p) {
      if (destroyed) return;
      p = !!p;
      heldByReduce = false;
      if (p && !loop && t >= 1) t = 0;
      if (p === playing) return;
      playing = p;
      if (ui) {
        ui.play.classList.toggle('cf-on', p);
        ui.play.setAttribute('aria-label', p ? 'Pause' : 'Play');
        if (p) ui.label.removeAttribute('aria-live'); else ui.label.setAttribute('aria-live', 'polite');
      }
      sync();
      if (!p) draw(false);                          // settle the breathing
      emit('state', { playing: playing, speed: speed });
    }
    function setSpeed(n) {
      if (destroyed || !isNum(n)) return;
      n = clamp(n, 0.25, 2);
      if (ui) ui.slow.setAttribute('aria-pressed', n < 1 ? 'true' : 'false');
      if (n === speed) return;
      speed = n;
      emit('state', { playing: playing, speed: speed });
    }
    function seek(v) {
      if (destroyed || !isNum(v)) return;
      t = clamp(v, 0, 1);
      draw(false);
    }
    function step(d) {
      if (destroyed) return;
      setPlaying(false);
      var eps = 1e-6, target, i;
      if (d < 0) {
        target = steps[steps.length - 1];
        for (i = steps.length - 1; i >= 0; i--) if (steps[i] < t - eps) { target = steps[i]; break; }
      } else {
        target = steps[0];
        for (i = 0; i < steps.length; i++) if (steps[i] > t + eps) { target = steps[i]; break; }
      }
      seek(target);
    }
    function onClick(ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('.cf-btn') : null;
      if (!b || !root.contains(b)) return;
      if (b.classList.contains('cf-play')) setPlaying(!playing);
      else if (b.classList.contains('cf-prev')) step(-1);
      else if (b.classList.contains('cf-next')) step(1);
      else if (b.classList.contains('cf-slow')) setSpeed(speed < 1 ? 1 : 0.5);
    }
    function onVis() { pageVisible = !document.hidden; sync(); }
    // prefers-reduced-motion switched while mounted: switching it on pauses a playing figure; switching
    // it off again resumes only a figure that it paused (a user's own pause or play wins)
    function onMotion() {
      if (destroyed) return;
      reduce = !!(mql && mql.matches);
      if (reduce && playing) { setPlaying(false); heldByReduce = true; }
      else if (!reduce && heldByReduce) setPlaying(true);
    }

    if (ui) {
      root.addEventListener('click', onClick);
      ui.slow.setAttribute('aria-pressed', speed < 1 ? 'true' : 'false');
      ui.label.setAttribute('aria-live', 'polite');
    }
    document.addEventListener('visibilitychange', onVis);
    if (mql) { if (mql.addEventListener) mql.addEventListener('change', onMotion); else if (mql.addListener) mql.addListener(onMotion); }
    var io = null;
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(function (entries) {
        var e = entries[entries.length - 1];
        onScreen = !!(e && e.isIntersecting);
        sync();
      });
      io.observe(el);
    }

    var ctl = {
      play: function () { setPlaying(true); },
      pause: function () { setPlaying(false); },
      toggle: function () { setPlaying(!playing); },
      setSpeed: setSpeed,
      seek: seek,
      step: function (d) { step(d < 0 ? -1 : 1); },
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        active = false;
        playing = false;
        running.delete(frame);
        if (io) io.disconnect();
        document.removeEventListener('visibilitychange', onVis);
        if (mql) { if (mql.removeEventListener) mql.removeEventListener('change', onMotion); else if (mql.removeListener) mql.removeListener(onMotion); }
        root.removeEventListener('click', onClick);
        handlers = { frame: [], state: [] };
        if (instances.get(el) === ctl) instances.delete(el);
        el.innerHTML = '';
      },
      on: function (type, fn) {
        if (destroyed || !handlers[type] || typeof fn !== 'function') return function () {};
        handlers[type].push(fn);
        return function () { var i = handlers[type].indexOf(fn); if (i >= 0) handlers[type].splice(i, 1); };
      },
      get playing() { return playing; },
      get t() { return t; },
      get speed() { return speed; }
    };
    instances.set(el, ctl);
    draw(false);
    if (autoplay) setPlaying(true);
    return ctl;
  }

  injectStyle();
  window.CaliFigure = Object.freeze({ VERSION: VERSION, STYLE: STYLE, has: has, still: still, mount: mount });
})();
