/*
 * js/charts.js  ->  window.CaliCharts       Small inline-SVG charts shared by the Progress screen and the exercise detail.
 * Hand-built SVG strings: no libraries, no DOM, no storage, no clock. Each function returns a string of SVG markup that
 * the caller puts into innerHTML (the markup is self-contained and contains no element ids, so it can appear any number
 * of times on a page). Classic script, one IIFE, one global. Loaded before js/screens/*.js (see index.html).
 *
 * CONTRACT (binding for the implementer and for the screens that call it)
 *   CaliCharts.line(points, opts) -> string of inline SVG markup ('' when there are fewer than 2 points)
 *       points: [ { label: string (x-axis text such as '7 Dec'), value: number, note?: string } ] in time order
 *       opts:   { height = 140, unit = '' (appended to axis numbers), goal?: number (a dashed goal line with a small
 *                 label), color = 'var(--accent)', area = true, dots = true, yMin?: number }
 *   CaliCharts.bars(items, opts) -> string   ('' when there are no items)
 *       items:  [ { label, value, color? } ]        opts: { height = 120, unit = '', max?: number }
 *   CaliCharts.spark(values, opts) -> string        a tiny axis-less line ('' when there are no finite values)
 *       opts:   { width = 80, height = 24, color = 'var(--accent)' }
 *   All three: responsive (a viewBox and width 100%), colours only from CSS variables, text in the UI font, an
 *   accessible title, no element ids, sensible with one or zero points, and correct in both themes (Night and Dawn).
 *   Dynamic text (labels, notes, units) is escaped before it goes into the markup.
 *
 * HOW IT IS IMPLEMENTED (so callers know what to expect)
 *   - line() and bars() draw in a 400-unit wide box scaled to the container (the <svg> has width:100%, height:auto and
 *     max-width:520px, centred), so on a phone the small text is about 10 px and on desktop about 15 px.
 *   - line(): straight segments (honest with few points), 3 or 4 quiet grid lines with value labels (number + unit),
 *     x labels for the first and last point and evenly spaced ones between that never overlap, an optional dashed goal
 *     line labelled "Goal 20 s", the last point marked with a ring and its value, the area under the line at 12 %
 *     opacity. The y range starts at 0 unless opts.yMin is given or all the data sits far above 0 (lowest value above
 *     60 % of the top); the goal is always inside the range; the top gets padding. Hovering a dot shows its label,
 *     value and note (an SVG <title>). Strokes do not scale with the box (vector-effect), so they stay crisp.
 *   - bars(): rounded bars from a zero baseline, value label (number + unit) above each bar, a label under each,
 *     labels shortened to fit. Zero values draw no bar, only the label.
 *   - spark(): a line scaled to its own min and max (a flat series draws a flat line mid-height) with a dot on the last
 *     point; a single value draws just that dot.
 *   - The unit is appended as given with one space when it is a word ('s' becomes '20 s', 'reps' becomes '20 reps').
 *   - Colours: grid var(--s3), axis text var(--t2), strong text var(--text); the series colour is opts.color.
 */
(function () {
  'use strict';

  const W = 400;
  const FS = 12;                       /* label font size in box units */
  const CHAR = 6.4;                    /* average glyph width at FS, used to estimate label widths */
  const FONT = 'font-family:var(--fb),system-ui,sans-serif;font-size:' + FS + 'px';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC[c]); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function r1(n) { return Math.round(n * 10) / 10; }
  function num(v) {
    if (Number.isInteger(v)) return String(v);
    const t = String(Math.round(v * 10) / 10);
    return t === '-0' ? '0' : t;
  }
  function withUnit(v, unit) {
    const u = String(unit == null ? '' : unit).trim();
    return num(v) + (u ? ' ' + u : '');
  }
  function clip(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s;
  }
  function textW(s) { return String(s).length * CHAR; }

  /* the shared opening tag: viewBox, width 100%, accessible name */
  function open(w, h, label, extraStyle) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="' + esc(label) +
      '" focusable="false" style="display:block;width:100%;height:auto;' + (extraStyle || '') + 'overflow:visible">' +
      '<title>' + esc(label) + '</title>';
  }

  /* a "nice" step (1, 2, 2.5, 5 times a power of ten) near raw */
  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / p;
    const m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return m * p;
  }

  /* y axis: { lo, hi, step, ticks:[...] } covering lo..hi with a little headroom */
  function axis(dataMin, dataMax, goal, yMin) {
    let hi = dataMax, lo = dataMin;
    if (isNum(goal)) { hi = Math.max(hi, goal); lo = Math.min(lo, goal); }
    let base;
    if (isNum(yMin)) base = yMin;
    else if (dataMin > 0 && !isNum(goal) && dataMin > 0.6 * hi && hi > dataMin) {
      /* the data sits far above zero: start a little under it so the movement shows */
      base = Math.max(0, dataMin - (hi - dataMin) * 0.6);
    } else if (dataMin > 0 && isNum(goal) && lo > 0.6 * hi && hi > lo) {
      base = Math.max(0, lo - (hi - lo) * 0.6);
    } else base = Math.min(0, dataMin);
    if (hi <= base) hi = base + 1;
    const span0 = hi - base;
    let step = niceStep((span0 * 1.08) / 3);
    if ((span0 * 1.08) / step > 4.6) step = niceStep(step * 1.01 * 2);
    const lo2 = Math.floor(base / step + 1e-9) * step;
    let top = hi + span0 * 0.08;
    top = Math.ceil(top / step - 1e-9) * step;
    if (top <= hi) top += step;
    const ticks = [];
    for (let v = lo2; v <= top + step * 1e-6; v += step) ticks.push(r1(v * 1000) / 1000);
    return { lo: lo2, hi: top, step, ticks };
  }

  /* ------------------------------------------------------------------ line */
  function line(points, opts) {
    const pts = (Array.isArray(points) ? points : []).filter(p => p && isNum(p.value))
      .map(p => ({ label: String(p.label == null ? '' : p.label), value: p.value, note: p.note }));
    if (pts.length < 2) return '';
    opts = opts || {};
    const H = Math.max(80, Math.min(400, Number(opts.height) || 140));
    const unit = opts.unit == null ? '' : String(opts.unit);
    const color = opts.color || 'var(--accent)';
    const goal = isNum(opts.goal) && opts.goal > 0 ? opts.goal : null;
    const vals = pts.map(p => p.value);
    const dMin = Math.min.apply(null, vals), dMax = Math.max.apply(null, vals);
    const ax = axis(dMin, dMax, goal, isNum(opts.yMin) ? opts.yMin : undefined);

    const tickLabels = ax.ticks.map(t => withUnit(t, unit));
    const padL = Math.max(26, Math.ceil(Math.max.apply(null, tickLabels.map(textW))) + 10);
    const padR = 14, padT = 20, padB = 24;
    const x0 = padL + 8, x1 = W - padR - 8;
    const yTop = padT, yBot = H - padB;
    const X = i => x0 + (x1 - x0) * (pts.length === 1 ? 0.5 : i / (pts.length - 1));
    const Y = v => yBot - (yBot - yTop) * ((v - ax.lo) / (ax.hi - ax.lo));

    const last = pts[pts.length - 1];
    const label = 'Line chart of ' + pts.length + ' values' + (unit.trim() ? ' in ' + unit.trim() : '') + ', from ' +
      withUnit(pts[0].value, unit) + ' on ' + pts[0].label + ' to ' + withUnit(last.value, unit) + ' on ' + last.label +
      (goal !== null ? ', goal ' + withUnit(goal, unit) : '');
    let s = open(W, H, label, 'max-width:520px;margin:0 auto;');

    /* grid and y labels */
    s += '<g style="' + FONT + '">';
    ax.ticks.forEach((t, i) => {
      const y = Y(t);
      if (!(goal !== null && Math.abs(t - goal) < 1e-9)) {
        s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + r1(y) + '" y2="' + r1(y) + '" style="stroke:var(--s3);stroke-width:1" vector-effect="non-scaling-stroke"/>';
      }
      s += '<text x="' + (padL - 6) + '" y="' + r1(y + 4) + '" text-anchor="end" style="fill:var(--t2)">' + esc(tickLabels[i]) + '</text>';
    });
    /* baseline a touch stronger */
    s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + r1(yBot) + '" y2="' + r1(yBot) + '" style="stroke:var(--s4);stroke-width:1" vector-effect="non-scaling-stroke"/>';

    /* x labels: first, last and evenly spaced ones between that do not touch */
    const maxLab = Math.min(11, Math.max.apply(null, pts.map(p => String(p.label == null ? '' : p.label).length)));
    const labW = Math.max(24, maxLab * CHAR) + 14;
    const perIdx = (x1 - x0) / (pts.length - 1);
    let picked = [0, pts.length - 1];
    for (let n = Math.min(pts.length, Math.floor((x1 - x0) / labW) + 1); n > 2; n--) {
      const cand = [];
      for (let k = 0; k < n; k++) {
        const idx = Math.round((k * (pts.length - 1)) / (n - 1));
        if (cand.indexOf(idx) < 0) cand.push(idx);
      }
      let ok = true;
      for (let k = 1; k < cand.length; k++) if ((cand[k] - cand[k - 1]) * perIdx < labW) ok = false;
      if (ok) { picked = cand; break; }
    }
    picked.forEach(idx => {
      s += '<text x="' + r1(X(idx)) + '" y="' + (H - 6) + '" text-anchor="middle" style="fill:var(--t2)">' + esc(clip(pts[idx].label, 11)) + '</text>';
    });

    /* goal line */
    let goalY = null;
    if (goal !== null) {
      goalY = Y(goal);
      s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + r1(goalY) + '" y2="' + r1(goalY) + '" style="stroke:var(--text);stroke-opacity:.55;stroke-width:1.2" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>';
      s += '<text x="' + (padL + 4) + '" y="' + r1(goalY - 5) + '" text-anchor="start" style="fill:var(--text);font-weight:600;paint-order:stroke;stroke:var(--s1);stroke-width:3px;stroke-linejoin:round">Goal ' + esc(withUnit(goal, unit)) + '</text>';
    }
    s += '</g>';

    /* area + line */
    const path = pts.map((p, i) => (i ? 'L' : 'M') + r1(X(i)) + ' ' + r1(Y(p.value))).join('');
    if (opts.area !== false) {
      s += '<path d="' + path + 'L' + r1(X(pts.length - 1)) + ' ' + r1(yBot) + 'L' + r1(X(0)) + ' ' + r1(yBot) + 'Z" style="fill:' + esc(color) + ';fill-opacity:.12;stroke:none"/>';
    }
    s += '<path d="' + path + '" fill="none" style="stroke:' + esc(color) + ';stroke-width:2.2;stroke-linejoin:round;stroke-linecap:round" vector-effect="non-scaling-stroke"/>';

    /* dots with hover titles (the last one gets its own marker below) */
    if (opts.dots !== false && pts.length <= 45) {
      pts.forEach((p, i) => {
        if (i === pts.length - 1) return;
        s += '<circle cx="' + r1(X(i)) + '" cy="' + r1(Y(p.value)) + '" r="3" style="fill:var(--s1);stroke:' + esc(color) + ';stroke-width:1.8"><title>' +
          esc(p.label + ': ' + withUnit(p.value, unit) + (p.note ? ' – ' + p.note : '')) + '</title></circle>';
      });
    }

    /* last point: halo, ring, value */
    const lx = X(pts.length - 1), ly = Y(last.value);
    s += '<circle cx="' + r1(lx) + '" cy="' + r1(ly) + '" r="8" style="fill:' + esc(color) + ';fill-opacity:.2"/>';
    s += '<circle cx="' + r1(lx) + '" cy="' + r1(ly) + '" r="4.2" style="fill:' + esc(color) + ';stroke:var(--s1);stroke-width:1.5"><title>' +
      esc(last.label + ': ' + withUnit(last.value, unit) + (last.note ? ' – ' + last.note : '')) + '</title></circle>';
    let vy = ly - 13;
    if (goalY !== null && Math.abs(vy - goalY) < 14 && ly + 20 <= yBot + 14) vy = ly + 22;   /* keep clear of the goal line */
    if (vy < FS) vy = ly + 22;
    s += '<text x="' + r1(Math.min(lx + 6, W - 4)) + '" y="' + r1(vy) + '" text-anchor="end" style="' + FONT +
      ';fill:var(--text);font-weight:700;paint-order:stroke;stroke:var(--s1);stroke-width:3px;stroke-linejoin:round">' + esc(withUnit(last.value, unit)) + '</text>';

    return s + '</svg>';
  }

  /* ------------------------------------------------------------------ bars */
  function bars(items, opts) {
    const list = (Array.isArray(items) ? items : []).filter(it => it && isNum(it.value))
      .map(it => ({ label: String(it.label == null ? '' : it.label), value: it.value, color: it.color }));
    if (!list.length) return '';
    opts = opts || {};
    const H = Math.max(70, Math.min(400, Number(opts.height) || 120));
    const unit = opts.unit == null ? '' : String(opts.unit);
    const max = isNum(opts.max) && opts.max > 0 ? opts.max : Math.max(1, Math.max.apply(null, list.map(it => it.value)));
    const padT = 20, padB = 22, padX = 10;
    const yBot = H - padB, yTop = padT;
    const slot = (W - padX * 2) / list.length;
    const bw = Math.max(6, Math.min(44, slot * 0.62));
    const labelChars = Math.max(3, Math.floor((slot - 4) / CHAR));
    const valChars = Math.max.apply(null, list.map(it => withUnit(it.value, unit).length));
    const showUnitInValue = slot >= valChars * CHAR + 2;
    const label = 'Bar chart of ' + list.length + ' values' + (unit.trim() ? ' in ' + unit.trim() : '') + ': ' +
      list.slice(0, 12).map(it => it.label + ' ' + withUnit(it.value, unit)).join(', ') + (list.length > 12 ? ' and more' : '');
    let s = open(W, H, label, 'max-width:520px;margin:0 auto;');
    s += '<g style="' + FONT + '">';
    s += '<line x1="' + padX + '" x2="' + (W - padX) + '" y1="' + r1(yBot) + '" y2="' + r1(yBot) + '" style="stroke:var(--s4);stroke-width:1" vector-effect="non-scaling-stroke"/>';
    list.forEach((it, i) => {
      const cx = padX + slot * i + slot / 2;
      const h = Math.max(0, Math.min(1, it.value / max)) * (yBot - yTop);
      const col = it.color || 'var(--accent)';
      if (h > 0.5) {
        const hh = Math.max(h, 3), rr = Math.min(5, bw / 2, hh);
        const x = cx - bw / 2, y = yBot - hh;
        s += '<path d="M' + r1(x) + ' ' + r1(yBot) + 'V' + r1(y + rr) + 'Q' + r1(x) + ' ' + r1(y) + ' ' + r1(x + rr) + ' ' + r1(y) +
          'H' + r1(x + bw - rr) + 'Q' + r1(x + bw) + ' ' + r1(y) + ' ' + r1(x + bw) + ' ' + r1(y + rr) + 'V' + r1(yBot) + 'Z" style="fill:' + esc(col) + '"><title>' +
          esc(it.label + ': ' + withUnit(it.value, unit)) + '</title></path>';
      }
      s += '<text x="' + r1(cx) + '" y="' + r1(yBot - h - 6) + '" text-anchor="middle" style="fill:var(--text);font-weight:600">' +
        esc(showUnitInValue ? withUnit(it.value, unit) : num(it.value)) + '</text>';
      s += '<text x="' + r1(cx) + '" y="' + (H - 6) + '" text-anchor="middle" style="fill:var(--t2)">' + esc(clip(it.label, labelChars)) + '</text>';
    });
    return s + '</g></svg>';
  }

  /* ------------------------------------------------------------------ spark */
  function spark(values, opts) {
    const v = (Array.isArray(values) ? values : []).filter(isNum);
    if (!v.length) return '';
    opts = opts || {};
    const w = Math.max(20, Math.min(400, Number(opts.width) || 80));
    const h = Math.max(10, Math.min(200, Number(opts.height) || 24));
    const color = opts.color || 'var(--accent)';
    const pad = 3.5;
    const lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    const X = i => v.length === 1 ? w / 2 : pad + (w - pad * 2) * (i / (v.length - 1));
    const Y = val => hi === lo ? h / 2 : (h - pad) - (h - pad * 2) * ((val - lo) / (hi - lo));
    const label = 'Trend of ' + v.length + ' value' + (v.length === 1 ? '' : 's') + ', latest ' + num(v[v.length - 1]);
    let s = open(w, h, label, 'max-width:' + w + 'px;');
    if (v.length > 1) {
      s += '<path d="' + v.map((val, i) => (i ? 'L' : 'M') + r1(X(i)) + ' ' + r1(Y(val))).join('') +
        '" fill="none" style="stroke:' + esc(color) + ';stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round" vector-effect="non-scaling-stroke"/>';
    }
    s += '<circle cx="' + r1(X(v.length - 1)) + '" cy="' + r1(Y(v[v.length - 1])) + '" r="2.4" style="fill:' + esc(color) + '"/>';
    return s + '</svg>';
  }

  window.CaliCharts = { line: line, bars: bars, spark: spark };
})();
