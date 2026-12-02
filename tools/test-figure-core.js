#!/usr/bin/env node
/*
 * tools/test-figure-core.js — numeric tests for js/figure-core.js (window.CaliFigureCore, pose format v1).
 *
 * Run:   node tools/test-figure-core.js
 * Prints one line per check ("ok   <name>" or "FAIL <name>  -- <details>"), then a summary line, and exits
 * with code 1 if any check failed (0 otherwise). No test framework, no dependencies.
 *
 * The core is loaded into a vm context in which a bare object stands in for window, which also proves that
 * it needs no DOM, console or timers. Tolerance is 1e-6 unless a check says otherwise.
 *
 * Sections: load · BODY · standing · front · shoulder/head/spine · IK · FK · len · hand/toe/foot · G helpers
 *           · blending · sampling · registry/normalising · bounds · propBox · lint · robustness
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.join(__dirname, '..', 'js', 'figure-core.js');
const SRC = fs.readFileSync(FILE, 'utf8');

function loadCore() {
  const win = {};
  vm.runInNewContext(SRC, { window: win }, { filename: FILE });
  return { win, C: win.CaliFigureCore };
}

// ------------------------------------------------------------------------------------------------ harness
let passed = 0, failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('ok   ' + name); }
  else { failed++; console.log('FAIL ' + name + (detail !== undefined ? '  -- ' + detail : '')); }
}
const TOL = 1e-6;
const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= (tol === undefined ? TOL : tol);
const nearPt = (p, q, tol) => Array.isArray(p) && Array.isArray(q) && p.length === 2 && near(p[0], q[0], tol) && near(p[1], q[1], tol);
const js = v => JSON.stringify(v);
function eq(name, got, want, tol) { check(name, near(got, want, tol), 'got ' + got + ', want ' + want); }
function eqPt(name, got, want, tol) { check(name, nearPt(got, want, tol), 'got ' + js(got) + ', want ' + js(want)); }
function is(name, got, want) { check(name, got === want, 'got ' + js(got) + ', want ' + js(want)); }
function throws(name, fn, type) {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  check(name, !!err && (!type || err.name === type), err ? 'threw ' + err.name + ': ' + err.message : 'did not throw');
}
function noThrow(name, fn) {
  try { fn(); check(name, true); } catch (e) { check(name, false, 'threw ' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e)); }
}
// structural comparison that works across vm realms; numbers within tol
function same(a, b, tol) {
  if (typeof a === 'number' && typeof b === 'number') return near(a, b, tol === undefined ? 0 : tol) || (a !== a && b !== b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => same(v, b[i], tol));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).filter(k => a[k] !== undefined).sort(), kb = Object.keys(b).filter(k => b[k] !== undefined).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
    return ka.every(k => same(a[k], b[k], tol));
  }
  return a === b;
}
function sameAs(name, got, want, tol) { check(name, same(got, want, tol), 'got ' + js(got) + ', want ' + js(want)); }
function allFinite(v) {
  if (typeof v === 'number') return isFinite(v);
  if (Array.isArray(v)) return v.every(allFinite);
  if (v && typeof v === 'object') return Object.keys(v).every(k => allFinite(v[k]));
  return true;
}
function rng(seed) {                    // mulberry32, deterministic
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const rad = d => d * Math.PI / 180;
const D = d => [Math.cos(rad(d)), Math.sin(rad(d))];
const plus = (p, q, k) => [p[0] + (k === undefined ? 1 : k) * q[0], p[1] + (k === undefined ? 1 : k) * q[1]];
const cross = (root, to, mid) => (to[0] - root[0]) * (mid[1] - root[1]) - (to[1] - root[1]) * (mid[0] - root[0]);
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
// independent implementation of the contract's IK formula
function refIK(root, to, L1, L2, bend) {
  const v = [to[0] - root[0], to[1] - root[1]], len = Math.hypot(v[0], v[1]);
  const d = Math.min(Math.max(len, Math.abs(L1 - L2) + 0.01), L1 + L2 - 0.01);
  const a = len < 1e-9 ? 0 : Math.atan2(v[1], v[0]);
  const A = Math.acos(Math.min(1, Math.max(-1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d))));
  return {
    mid: [root[0] + L1 * Math.cos(a + bend * A), root[1] + L1 * Math.sin(a + bend * A)],
    end: [root[0] + d * Math.cos(a), root[1] + d * Math.sin(a)],
    miss: Math.abs(len - d)
  };
}

const { win, C } = loadCore();
const G = C && C.G;

// --------------------------------------------------------------------------------------------------- load
check('load: attaches window.CaliFigureCore', !!C && typeof C === 'object');
if (!C) { console.log('\ncannot continue without the core'); process.exit(1); }
sameAs('load: exactly one global is attached to window', Object.keys(win), ['CaliFigureCore']);
{
  const sandbox = {};
  let ok = false, detail;
  try { vm.runInNewContext(SRC, sandbox); ok = !!sandbox.CaliFigureCore && sandbox.CaliFigureCore.VERSION === 1; }
  catch (e) { detail = String(e); }
  check('load: also loads in a context with no window at all (falls back to globalThis)', ok, detail);
  const body = SRC.replace(/^\s*\/\*[\s\S]*?\*\//, '');
  check('load: file is one IIFE that starts with \'use strict\'', /^\s*\(function \(\) \{\s*'use strict';/.test(body) && /\}\)\(\);\s*$/.test(body));
  check('load: no DOM / console / timer / module usage in the code',
    !/\bdocument\b|\bconsole\b|\bsetTimeout\b|\bsetInterval\b|\brequestAnimationFrame\b|\brequire\(|\bimport\b|\bexport\b|\blocalStorage\b/.test(body.replace(/\/\/[^\n]*/g, '')));
}
is('load: VERSION is 1', C.VERSION, 1);
{
  const fns = ['register', 'registerAll', 'has', 'ids', 'get', 'solve', 'sample', 'frameTimes', 'bounds', 'propBox', 'lint', 'lintAll'];
  check('load: every contract function exists', fns.every(f => typeof C[f] === 'function'), fns.filter(f => typeof C[f] !== 'function').join(','));
  const gs = ['dir', 'add', 'sub', 'scale', 'polar', 'dist', 'angle', 'lerp', 'mid', 'chain', 'ankleFromToe', 'ankleFromHeel', 'ankleFlat', 'ik'];
  check('load: every contract G helper exists', gs.every(f => typeof G[f] === 'function'), gs.filter(f => typeof G[f] !== 'function').join(','));
  check('load: API, G and BODY are frozen', Object.isFrozen(C) && Object.isFrozen(G) && Object.isFrozen(C.BODY));
}

// --------------------------------------------------------------------------------------------------- BODY
{
  const want = { torso: 52, neck: 8, headR: 10.5, upperArm: 30, foreArm: 32, hand: 9, thigh: 44, shin: 43, foot: 15, heel: 5, ankleH: 7 };
  Object.keys(want).forEach(k => is('BODY.' + k + ' = ' + want[k], C.BODY[k], want[k]));
  is('BODY has no other keys', Object.keys(C.BODY).length, Object.keys(want).length);
}

// ----------------------------------------------------------------------------------------------- standing
const STAND = () => ({ hip: [0, 94], torso: 90, arm: { a: -90, b: -90 }, leg: { a: -90, b: -90 } });
{
  const J = C.solve(STAND());
  eq('standing: ankle y = 7', J.legNear.end[1], 7);
  eq('standing: knee y = 50', J.legNear.mid[1], 50);
  eq('standing: hip y = 94', J.hip[1], 94);
  eq('standing: chest y = 146', J.chest[1], 146);
  eq('standing: neck top y = 154', J.neck[1], 154);
  eq('standing: head centre y = 164.5', J.head[1], 164.5);
  eq('standing: crown y = 175', J.crown[1], 175);
  eqPt('standing: toe tip on the floor at [15, 0]', J.legNear.toe, [15, 0]);
  eqPt('standing: heel on the floor at [-5, 0]', J.legNear.heel, [-5, 0]);
  eqPt('standing: elbow [0, 116]', J.armNear.mid, [0, 116]);
  eqPt('standing: grip point [0, 84]', J.armNear.end, [0, 84]);
  eqPt('standing: hand tip [0, 75]', J.armNear.tip, [0, 75]);
  check('standing: everything is on x = 0 except the feet', [J.hip, J.chest, J.shoulder, J.neck, J.head, J.crown, J.legFar.mid, J.legFar.end].every(p => near(p[0], 0)));
  check('standing: near and far limbs coincide when arm/leg are given once', same(J.armNear, J.armFar, 0) && same(J.legNear, J.legFar, 0));
  check('standing: points are fresh arrays (not shared)', J.armNear.root !== J.armFar.root && J.armNear.root !== J.shoulder && J.legNear.root !== J.hip);
  const keysArm = ['root', 'mid', 'end', 'tip', 'upperDeg', 'lowerDeg', 'handDeg', 'miss', 'len'];
  const keysLeg = ['root', 'mid', 'end', 'toe', 'heel', 'upperDeg', 'lowerDeg', 'toeDeg', 'miss', 'len'];
  const top = ['hip', 'chest', 'shoulder', 'neck', 'head', 'spineCtrl', 'front', 'torsoDeg', 'headDeg', 'armNear', 'armFar', 'legNear', 'legFar'];
  check('solve: result has every contract field', top.every(k => k in J) && keysArm.every(k => k in J.armNear && k in J.armFar) && keysLeg.every(k => k in J.legNear && k in J.legFar));
}

// -------------------------------------------------------------------------------------------------- front
{
  const f = t => C.solve({ hip: [0, 100], torso: t }).front;
  eqPt('front: torso 90 (standing) faces +x', f(90), [1, 0], 0);
  eqPt('front: torso 0 (plank) faces down', f(0), [0, -1], 0);
  eqPt('front: torso 180 (on the back) faces up', f(180), [0, 1], 0);
  eqPt('front: torso -90 (handstand) faces -x', f(-90), [-1, 0], 0);
  eqPt('front: general case F = dir(torso - 90)', f(37), D(-53));
  const plank = C.solve({ hip: [0, 40], torso: 0 }), back = C.solve({ hip: [0, 12], torso: 180 }), hs = C.solve({ hip: [0, 120], torso: -90 });
  check('front: plank has its head toward +x', plank.head[0] > plank.chest[0] && plank.chest[0] > plank.hip[0]);
  check('front: lying on the back has its head toward -x', back.head[0] < back.chest[0] && back.chest[0] < back.hip[0]);
  check('front: handstand has hips above shoulders above head', hs.hip[1] > hs.shoulder[1] && hs.shoulder[1] > hs.head[1]);
  eq('solve: torsoDeg echoes the pose', C.solve({ hip: [0, 0], torso: -123.5 }).torsoDeg, -123.5, 0);
}

// ---------------------------------------------------------------------------------- shoulder, head, spine
{
  const base = { hip: [3, 90], torso: 90 };
  const J0 = C.solve(base);
  eqPt('chest = hip + 52*dir(torso)', C.solve({ hip: [3, 90], torso: 30 }).chest, plus([3, 90], D(30), 52));
  eqPt('shrug 0, reach 0: shoulder = chest', J0.shoulder, J0.chest);
  eqPt('shrug +5 standing: shoulder 5 up (toward the ears)', C.solve({ ...base, shrug: 5 }).shoulder, [3, 147]);
  eqPt('shrug -4 standing: shoulder 4 down (depressed)', C.solve({ ...base, shrug: -4 }).shoulder, [3, 138]);
  eqPt('shrug +5 in a plank (torso 0): shoulder 5 toward the head (+x)', C.solve({ hip: [0, 40], torso: 0, shrug: 5 }).shoulder, [57, 40]);
  eqPt('shrug +6 in a handstand (torso -90): shoulder 6 toward the floor', C.solve({ hip: [0, 120], torso: -90, shrug: 6 }).shoulder, [0, 62]);
  eqPt('reach +3 standing: shoulder 3 toward the front (+x)', C.solve({ ...base, reach: 3 }).shoulder, [6, 142]);
  eqPt('reach -2 standing: shoulder 2 toward the back (-x)', C.solve({ ...base, reach: -2 }).shoulder, [1, 142]);
  eqPt('reach +4 in a plank: shoulder 4 toward the floor', C.solve({ hip: [0, 40], torso: 0, reach: 4 }).shoulder, [52, 36]);
  {
    const J = C.solve({ hip: [10, 20], torso: 37, shrug: 2.5, reach: -1.5 });
    eqPt('shoulder = chest + shrug*dir(torso) + reach*F (general)', J.shoulder, plus(plus(J.chest, D(37), 2.5), D(-53), -1.5));
    check('arms attach at the shoulder, legs at the hip', nearPt(J.armNear.root, J.shoulder, 0) && nearPt(J.armFar.root, J.shoulder, 0) && nearPt(J.legNear.root, J.hip, 0) && nearPt(J.legFar.root, J.hip, 0));
    check('shrug / reach do not move chest, neck or head', nearPt(J.chest, C.solve({ hip: [10, 20], torso: 37 }).chest, 0) && nearPt(J.head, C.solve({ hip: [10, 20], torso: 37 }).head, 0));
  }
  eqPt('shrug is clamped to +8', C.solve({ ...base, shrug: 20 }).shoulder, [3, 150]);
  eqPt('shrug is clamped to -6', C.solve({ ...base, shrug: -20 }).shoulder, [3, 136]);
  eqPt('reach is clamped to +6', C.solve({ ...base, reach: 9 }).shoulder, [9, 142]);
  eqPt('reach is clamped to -5', C.solve({ ...base, reach: -9 }).shoulder, [-2, 142]);

  eq('head 0: headDeg = torso', J0.headDeg, 90, 0);
  eqPt('head 0: neck top = chest + 8*dir(torso)', J0.neck, [3, 150]);
  eqPt('head 0: head centre = chest + 18.5*dir(torso)', J0.head, [3, 160.5]);
  {
    const J = C.solve({ ...base, head: 30 });
    eq('head +30: head direction = dir(torso - head) = 60', J.headDeg, 60, 0);
    eqPt('head +30: neck top', J.neck, plus([3, 142], D(60), 8));
    eqPt('head +30: head centre', J.head, plus([3, 142], D(60), 18.5));
    eqPt('head +30: crown = chest + 29*dir(headDeg)', J.crown, plus([3, 142], D(60), 29));
    check('head +30: chin toward the chest moves the head toward the front (+x when standing)', J.head[0] > J.chest[0]);
    eq('faceDeg = headDeg - 90', J.faceDeg, -30, 0);
  }
  check('head -20: looking up moves the head toward the back', C.solve({ ...base, head: -20 }).head[0] < 3);
  eqPt('head in a plank (torso 0, head -30): head lifts away from the floor', C.solve({ hip: [0, 40], torso: 0, head: -30 }).head, plus([52, 40], D(30), 18.5));

  eqPt('spine 0: control point is the hip-chest midpoint', J0.spineCtrl, [3, 116]);
  eqPt('spine +1 standing: control point 10 toward the BACK (-x)', C.solve({ ...base, spine: 1 }).spineCtrl, [-7, 116]);
  eqPt('spine -0.5 standing: control point 5 toward the front (+x)', C.solve({ ...base, spine: -0.5 }).spineCtrl, [8, 116]);
  eqPt('spine +1 in a plank (front is down): control point 10 up', C.solve({ hip: [0, 40], torso: 0, spine: 1 }).spineCtrl, [26, 50]);
  {
    const J = C.solve({ hip: [5, 30], torso: 140, spine: 0.6 });
    const m = [(J.hip[0] + J.chest[0]) / 2, (J.hip[1] + J.chest[1]) / 2];
    eqPt('spineCtrl = midpoint - spine*10*F (general)', J.spineCtrl, plus(m, J.front, -6));
    const K = C.solve({ hip: [5, 30], torso: 140 });
    check('spine does not move any joint (drawing only)', nearPt(J.hip, K.hip, 0) && nearPt(J.chest, K.chest, 0) && nearPt(J.shoulder, K.shoulder, 0) && nearPt(J.head, K.head, 0));
  }
  eqPt('spine is clamped to +1', C.solve({ ...base, spine: 3 }).spineCtrl, [-7, 116]);
  eqPt('spine is clamped to -1', C.solve({ ...base, spine: -3 }).spineCtrl, [13, 116]);
}

// ----------------------------------------------------------------------------------------------------- IK
{
  const B = C.BODY;
  const kinds = [
    { name: 'arm', key: 'armNear', L1: B.upperArm, L2: B.foreArm, rootOf: J => J.shoulder, def: -1 },
    { name: 'leg', key: 'legNear', L1: B.thigh, L2: B.shin, rootOf: J => J.hip, def: 1 }
  ];
  kinds.forEach(K => {
    let n = 0, badLen = 0, badSide = 0, badEnd = 0, badMiss = 0, badRef = 0, badDeg = 0, firstBad = '';
    [1, 0.6].forEach(len => {
      const L1 = K.L1 * len, L2 = K.L2 * len;
      const radii = [Math.abs(L1 - L2) + 0.5, 0.3 * (L1 + L2), 0.55 * (L1 + L2), 0.8 * (L1 + L2), L1 + L2 - 0.5];
      for (let deg = 0; deg < 360; deg += 15) {
        radii.forEach(r => [1, -1].forEach(bend => {
          const pose = { hip: [7, 55], torso: 70, shrug: 2, reach: 1 };
          const root = K.rootOf(C.solve(pose));
          const to = plus(root, D(deg), r);
          pose[K.name] = { to, bend, len };
          const L = C.solve(pose)[K.key];
          n++;
          if (!near(dist(L.root, L.mid), L1) || !near(dist(L.mid, L.end), L2)) { badLen++; firstBad = firstBad || js({ deg, r, bend, len }); }
          if (Math.sign(cross(L.root, to, L.mid)) !== bend) badSide++;
          if (!nearPt(L.end, to, 1e-9)) badEnd++;
          if (L.miss !== 0) badMiss++;
          const R = refIK(root, to, L1, L2, bend);
          if (!nearPt(L.mid, R.mid) || !nearPt(L.end, R.end) || !near(L.miss, R.miss)) badRef++;
          if (!near(L.upperDeg, Math.atan2(L.mid[1] - L.root[1], L.mid[0] - L.root[0]) * 180 / Math.PI) ||
              !near(L.lowerDeg, Math.atan2(L.end[1] - L.mid[1], L.end[0] - L.mid[0]) * 180 / Math.PI)) badDeg++;
        }));
      }
    });
    check('IK ' + K.name + ': both segments keep their length for ' + n + ' targets (len 1 and 0.6)', badLen === 0, badLen + ' bad, first ' + firstBad);
    check('IK ' + K.name + ': middle joint is on the side chosen by bend (sign of cross((to-root),(mid-root))) for ' + n + ' targets', badSide === 0, badSide + ' bad');
    check('IK ' + K.name + ': a reachable target is hit exactly (end = to) for ' + n + ' targets', badEnd === 0, badEnd + ' bad');
    check('IK ' + K.name + ': miss is 0 for reachable targets', badMiss === 0, badMiss + ' bad');
    check('IK ' + K.name + ': matches an independent implementation of the contract formula', badRef === 0, badRef + ' bad');
    check('IK ' + K.name + ': upperDeg / lowerDeg are the world angles of the solved segments', badDeg === 0, badDeg + ' bad');
  });

  // anatomical defaults
  {
    const J = C.solve({ hip: [0, 94], torso: 90, arm: { to: [20, 110] }, leg: { to: [10, 30] } });
    is('IK default bend: arms -1 (elbow on the clockwise side)', Math.sign(cross(J.armNear.root, [20, 110], J.armNear.mid)), -1);
    is('IK default bend: legs +1 (knee on the counter-clockwise side)', Math.sign(cross(J.legNear.root, [10, 30], J.legNear.mid)), 1);
    check('IK default bend standing: elbow toward the back, knee toward the front', J.armNear.mid[0] < 10 && J.legNear.mid[0] > 5);
    is('solve reports bend -1 / mode ik for a default arm', J.armNear.bend === -1 && J.armNear.mode === 'ik', true);
    is('solve reports bend +1 / mode ik for a default leg', J.legNear.bend === 1 && J.legNear.mode === 'ik', true);
    const P = C.solve({ hip: [0, 45], torso: 15, arm: { to: [50, 0] }, leg: { to: [-70, 12] } });
    check('IK default bend in a plank: elbow toward the feet, knee toward the floor', P.armNear.mid[0] < P.shoulder[0] && P.legNear.mid[1] < (P.hip[1] + P.legNear.end[1]) / 2);
    const H = C.solve({ hip: [0, 150], torso: -90, arm: { to: [0, 50] }, leg: { to: [0, 215] } });
    check('IK default bend in a handstand: elbow and knee toward the front (-x)', H.armNear.mid[0] < 0 && H.legNear.mid[0] < 0);
  }

  // out of reach
  {
    const root = [0, 146], to = plus(root, D(30), 100);
    const L = C.solve({ hip: [0, 94], torso: 90, arm: { to } }).armNear;
    eqPt('IK out of reach: end = root + (L1 + L2 - 0.01)*dir(a)', L.end, plus(root, D(30), 61.99));
    eq('IK out of reach: miss = |v| - (L1 + L2 - 0.01)', L.miss, 100 - 61.99);
    check('IK out of reach: the limb is straight and points at the target', Math.abs(L.upperDeg - 30) < 2 && Math.abs(L.lowerDeg - 30) < 2 && near(dist(L.root, L.mid), 30) && near(dist(L.mid, L.end), 32));
    const Lg = C.solve({ hip: [0, 94], torso: 90, leg: { to: [0, -20] } }).legNear;
    eqPt('IK out of reach (leg): end stops 86.99 from the hip', Lg.end, [0, 94 - 86.99]);
    eq('IK out of reach (leg): miss', Lg.miss, 114 - 86.99);
    const exact = C.solve({ hip: [0, 94], torso: 90, leg: { to: [0, 7] } }).legNear;
    eq('IK target exactly at full reach: miss is 0.01', exact.miss, 0.01);
    eqPt('IK target exactly at full reach: end 0.01 short', exact.end, [0, 7.01]);
  }
  // too close
  {
    const root = [0, 146], to = plus(root, D(200), 0.5);
    const L = C.solve({ hip: [0, 94], torso: 90, arm: { to } }).armNear;
    eqPt('IK too close: end = root + (|L1 - L2| + 0.01)*dir(a)', L.end, plus(root, D(200), 2.01));
    eq('IK too close: miss = (|L1 - L2| + 0.01) - |v|', L.miss, 2.01 - 0.5);
    check('IK too close: segments keep their length', near(dist(L.root, L.mid), 30) && near(dist(L.mid, L.end), 32));
    const Z = C.solve({ hip: [0, 94], torso: 90, arm: { to: [0, 146] } }).armNear;
    eqPt('IK target on the root: direction 0 is used, end = root + [2.01, 0]', Z.end, [2.01, 146]);
    eq('IK target on the root: miss = 2.01', Z.miss, 2.01);
    const Zl = C.solve({ hip: [0, 94], torso: 90, leg: { to: [0, 94] } }).legNear;
    eqPt('IK leg target on the hip: end = hip + [1.01, 0]', Zl.end, [1.01, 94]);
  }
  // G.ik
  {
    const r = G.ik([1, 2], [40, 20], 30, 32, -1), R = refIK([1, 2], [40, 20], 30, 32, -1);
    check('G.ik(root, to, L1, L2, bend) -> { mid, end, miss } per the contract formula', nearPt(r.mid, R.mid) && nearPt(r.end, R.end) && near(r.miss, R.miss) && Object.keys(r).sort().join() === 'end,mid,miss');
    is('G.ik: bend +1 puts mid on the counter-clockwise side', Math.sign(cross([1, 2], [40, 20], G.ik([1, 2], [40, 20], 30, 32, 1).mid)), 1);
    is('G.ik: bend -1 puts mid on the clockwise side', Math.sign(cross([1, 2], [40, 20], r.mid)), -1);
    is('G.ik: bend omitted acts as +1', Math.sign(cross([1, 2], [40, 20], G.ik([1, 2], [40, 20], 30, 32).mid)), 1);
    const far = G.ik([0, 0], [0, 200], 44, 43, 1);
    check('G.ik: out-of-reach clamping and miss', nearPt(far.end, [0, 86.99]) && near(far.miss, 200 - 86.99));
    const rnd = rng(7);
    let bad = 0;
    for (let i = 0; i < 500; i++) {
      const root = [rnd() * 200 - 100, rnd() * 200], to = [rnd() * 300 - 150, rnd() * 300 - 50];
      const L1 = 10 + rnd() * 40, L2 = 10 + rnd() * 40, bend = rnd() < 0.5 ? -1 : 1;
      const a = G.ik(root, to, L1, L2, bend), b = refIK(root, to, L1, L2, bend);
      if (!nearPt(a.mid, b.mid) || !nearPt(a.end, b.end) || !near(a.miss, b.miss) || !near(dist(root, a.mid), L1) || !near(dist(a.mid, a.end), L2)) bad++;
    }
    check('G.ik: 500 random cases match the reference and keep segment lengths (reachable or not)', bad === 0, bad + ' bad');
  }
}

// ----------------------------------------------------------------------------------------------------- FK
{
  const J = C.solve({ hip: [10, 80], torso: 100, arm: { a: 20, b: 75 }, leg: { a: -60, b: -110 } });
  eqPt('FK arm: mid = root + 30*dir(a)', J.armNear.mid, plus(J.shoulder, D(20), 30));
  eqPt('FK arm: end = mid + 32*dir(b)', J.armNear.end, plus(plus(J.shoulder, D(20), 30), D(75), 32));
  eqPt('FK leg: mid = hip + 44*dir(a)', J.legNear.mid, plus([10, 80], D(-60), 44));
  eqPt('FK leg: end = mid + 43*dir(b)', J.legNear.end, plus(plus([10, 80], D(-60), 44), D(-110), 43));
  check('FK: miss is 0 and mode is fk', J.armNear.miss === 0 && J.legNear.miss === 0 && J.armNear.mode === 'fk' && J.legNear.mode === 'fk');
  check('FK: upperDeg / lowerDeg are a and b exactly as given', J.armNear.upperDeg === 20 && J.armNear.lowerDeg === 75 && J.legNear.upperDeg === -60 && J.legNear.lowerDeg === -110);
  const W = C.solve({ hip: [0, 94], torso: 90, arm: { a: 270, b: 450 } }).armNear;
  check('FK: angles are not normalised (270 stays 270, 450 stays 450)', W.upperDeg === 270 && W.lowerDeg === 450);
  eqPt('FK: 270 draws like -90 and 450 like 90', W.end, [0, 146 - 30 + 32]);
  const S = C.solve({ hip: [0, 94], torso: 90, arm: { a: 35, b: 35 } }).armNear;
  eqPt('FK straight limb (a === b): end = root + 62*dir(a)', S.end, plus([0, 146], D(35), 62));
  is('FK straight limb reports bend 0', S.bend, 0);
  is('FK: measured bend sign for an anatomically flexed elbow is -1', C.solve({ hip: [0, 94], torso: 90, arm: { a: -90, b: 0 } }).armNear.bend, -1);
  is('FK: measured bend sign for an anatomically flexed knee is +1', C.solve({ hip: [0, 94], torso: 90, leg: { a: -60, b: -120 } }).legNear.bend, 1);
  const N = C.solve({ hip: [0, 94], torso: 90, armNear: { a: 0, b: 0 }, armFar: { a: 90, b: 90 }, legNear: { a: -90, b: -90 }, legFar: { a: -45, b: -90 } });
  check('FK: near and far limbs are independent', nearPt(N.armNear.end, [62, 146]) && nearPt(N.armFar.end, [0, 208]) && nearPt(N.legFar.mid, plus([0, 94], D(-45), 44)) && nearPt(N.legNear.end, [0, 7]));
  const O = C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 0 }, armFar: { a: 90, b: 90 } });
  check('arm + armFar: armFar overrides, armNear uses arm', nearPt(O.armNear.end, [62, 146]) && nearPt(O.armFar.end, [0, 208]));
}

// ---------------------------------------------------------------------------------------------------- len
{
  const J = C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 90, len: 0.5 }, leg: { a: -90, b: -90, len: 0.5 } });
  eqPt('len 0.5 FK arm: upper segment is 15', J.armNear.mid, [15, 146]);
  eqPt('len 0.5 FK arm: lower segment is 16', J.armNear.end, [15, 162]);
  eqPt('len 0.5 FK leg: knee 22 below the hip, ankle 21.5 below the knee', J.legNear.end, [0, 94 - 43.5]);
  eqPt('len does not scale the hand (still 9)', J.armNear.tip, [15, 171]);
  eqPt('len does not scale the foot', J.legNear.toe, [15, 94 - 43.5 - 7]);
  eq('len is reported on the limb', J.armNear.len, 0.5, 0);
  const I = C.solve({ hip: [0, 94], torso: 90, arm: { to: [20, 146], len: 0.5 } }).armNear;
  check('len 0.5 IK: segments are 15 and 16 and the target is hit', near(dist(I.root, I.mid), 15) && near(dist(I.mid, I.end), 16) && nearPt(I.end, [20, 146]));
  const F = C.solve({ hip: [0, 94], torso: 90, arm: { to: [100, 146], len: 0.5 } }).armNear;
  eqPt('len 0.5 IK out of reach: end stops at 31 - 0.01', F.end, [30.99, 146]);
  eq('len 0.5 IK out of reach: miss', F.miss, 100 - 30.99);
  eq('len below 0.35 is clamped to 0.35', C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 0, len: 0.1 } }).armNear.end[0], 62 * 0.35);
  eq('len above 1 is clamped to 1', C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 0, len: 1.7 } }).armNear.end[0], 62);
  eq('len defaults to 1', C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 0 } }).armNear.len, 1, 0);
}

// ------------------------------------------------------------------------------------------ hand, toe, foot
{
  const A = C.solve({ hip: [0, 94], torso: 90, arm: { a: -90, b: 20 } }).armNear;
  eq('hand default = the forearm direction (FK: b)', A.handDeg, 20, 0);
  eqPt('hand tip = end + 9*dir(hand)', A.tip, plus(A.end, D(20), 9));
  const AI = C.solve({ hip: [0, 94], torso: 90, arm: { to: [40, 120] } }).armNear;
  eq('hand default = the forearm direction (IK: elbow to grip)', AI.handDeg, Math.atan2(AI.end[1] - AI.mid[1], AI.end[0] - AI.mid[0]) * 180 / Math.PI);
  eqPt('hand default tip continues the forearm (IK)', AI.tip, plus(AI.end, [(AI.end[0] - AI.mid[0]) / 32, (AI.end[1] - AI.mid[1]) / 32], 9));
  const AH = C.solve({ hip: [0, 45], torso: 15, arm: { to: [50, 0], hand: 0 } }).armNear;
  check('explicit hand: 0 lays the hand along the floor', AH.handDeg === 0 && nearPt(AH.tip, [59, 0]));
  const AV = C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 0, hand: 135 } }).armNear;
  eqPt('explicit hand angle (FK)', AV.tip, plus([62, 146], D(135), 9));

  const Lg = C.solve({ hip: [0, 94], torso: 90, leg: { a: -90, b: -90 } }).legNear;
  eq('toe default = shin direction + 90 (standing: 0)', Lg.toeDeg, 0, 0);
  const L2 = C.solve({ hip: [0, 94], torso: 90, leg: { a: -60, b: -120 } }).legNear;
  eq('toe default follows the shin (b = -120 -> toe -30)', L2.toeDeg, -30, 0);
  eqPt('default foot geometry under a leaning shin', L2.toe, plus(plus(L2.end, D(-30), 15), D(-120), 7));
  const LI = C.solve({ hip: [-20, 50], torso: 60, leg: { to: [0, 7] } }).legNear;
  eq('toe default for an IK leg = angle(knee -> ankle) + 90', LI.toeDeg, Math.atan2(LI.end[1] - LI.mid[1], LI.end[0] - LI.mid[0]) * 180 / Math.PI + 90);
  const LT = C.solve({ hip: [-20, 50], torso: 60, leg: { to: [0, 7], toe: 0 } }).legNear;
  check('explicit toe: 0 keeps a planted foot flat under a leaning shin', LT.toeDeg === 0 && nearPt(LT.toe, [15, 0]) && nearPt(LT.heel, [-5, 0]));
  const LP = C.solve({ hip: [0, 150], torso: 90, leg: { a: -90, b: -90, toe: -90 } }).legNear;
  eqPt('pointed toes (toe = shin direction): toe tip = ankle + 15*u + 7*n', LP.toe, [-7, 150 - 87 - 15]);
  eqPt('pointed toes: heel = ankle - 5*u + 7*n', LP.heel, [-7, 150 - 87 + 5]);
  {
    let bad = 0;
    for (let t = -180; t <= 360; t += 20) {
      const L = C.solve({ hip: [3, 120], torso: 90, leg: { a: -80, b: -100, toe: t } }).legNear;
      const u = D(t), n = D(t - 90);
      if (!nearPt(L.toe, [L.end[0] + 15 * u[0] + 7 * n[0], L.end[1] + 15 * u[1] + 7 * n[1]]) ||
          !nearPt(L.heel, [L.end[0] - 5 * u[0] + 7 * n[0], L.end[1] - 5 * u[1] + 7 * n[1]])) bad++;
    }
    check('foot geometry formula holds for every toe angle', bad === 0, bad + ' bad');
  }
  const f = G.foot([0, 7], 0);
  check('foot geometry: standing flat gives toe tip [15, 0] and heel [-5, 0] for an ankle at [0, 7]', nearPt(f.toe, [15, 0], 0) && nearPt(f.heel, [-5, 0], 0));
  check('toe is ignored on arms and hand on legs', C.solve({ hip: [0, 94], torso: 90, arm: { a: 0, b: 0, toe: 77 }, leg: { a: -90, b: -90, hand: 77 } }).armNear.handDeg === 0 && C.solve({ hip: [0, 94], torso: 90, leg: { a: -90, b: -90, hand: 77 } }).legNear.toeDeg === 0);
}

// ---------------------------------------------------------------------------------------------- G helpers
{
  sameAs('G.dir: exact unit vectors for multiples of 90', [G.dir(0), G.dir(90), G.dir(180), G.dir(270), G.dir(-90), G.dir(360), G.dir(450), G.dir(-180), G.dir(-270), G.dir(-360)],
    [[1, 0], [0, 1], [-1, 0], [0, -1], [0, -1], [1, 0], [0, 1], [-1, 0], [0, 1], [1, 0]]);
  eqPt('G.dir(30) = [cos 30, sin 30]', G.dir(30), [Math.sqrt(3) / 2, 0.5]);
  eqPt('G.dir(-135)', G.dir(-135), [-Math.SQRT1_2, -Math.SQRT1_2]);
  { let bad = 0; for (let a = -720; a <= 720; a += 7.3) if (!nearPt(G.dir(a), D(a), 1e-12)) bad++; check('G.dir matches [cos, sin] everywhere', bad === 0, bad + ' bad'); }
  eqPt('G.add', G.add([1, 2], [10, -5]), [11, -3], 0);
  eqPt('G.sub', G.sub([1, 2], [10, -5]), [-9, 7], 0);
  eqPt('G.scale', G.scale([1.5, -2], 4), [6, -8], 0);
  eqPt('G.polar(from, deg, len)', G.polar([10, 20], 90, 5), [10, 25], 0);
  eqPt('G.polar general', G.polar([10, 20], 210, 8), plus([10, 20], D(210), 8));
  eq('G.dist', G.dist([1, 1], [4, 5]), 5);
  sameAs('G.angle: exact on the axes, in (-180, 180]', [G.angle([0, 0], [5, 0]), G.angle([0, 0], [0, 5]), G.angle([0, 0], [-5, 0]), G.angle([0, 0], [0, -5]), G.angle([2, 2], [2, 2])], [0, 90, 180, -90, 0]);
  eq('G.angle general', G.angle([1, 1], [2, 2]), 45);
  eq('G.angle third quadrant', G.angle([0, 0], [-1, -1]), -135);
  { let bad = 0; for (let a = -179; a <= 180; a += 13) if (!near(G.angle([3, 4], G.polar([3, 4], a, 17)), a, 1e-9)) bad++; check('G.angle inverts G.polar', bad === 0, bad + ' bad'); }
  eqPt('G.lerp', G.lerp([0, 10], [10, 30], 0.25), [2.5, 15]);
  check('G.lerp end points are exact', same(G.lerp([0.1, 0.2], [0.3, 0.7], 0), [0.1, 0.2], 0) && same(G.lerp([0.1, 0.2], [0.3, 0.7], 1), [0.3, 0.7], 0));
  eqPt('G.mid', G.mid([0, 10], [10, 30]), [5, 20], 0);
  eqPt('G.rotate about the origin', G.rotate([1, 0], 90), [0, 1]);
  eqPt('G.rotate about a point', G.rotate([3, 2], 180, [1, 2]), [-1, 2]);
  sameAs('G.nearestAngle puts an angle within 180 of the reference', [G.nearestAngle(350, 0), G.nearestAngle(-170, 170), G.nearestAngle(10, 350), G.nearestAngle(90, 100), G.nearestAngle(0, 720)], [-10, 190, 370, 90, 720]);
  {
    const pts = G.chain([0, 7], [[90, 43], [90, 44], [90, 52]]);
    check('G.chain returns the point after each segment (standing: knee, hip, chest)', pts.length === 3 && nearPt(pts[0], [0, 50]) && nearPt(pts[1], [0, 94]) && nearPt(pts[2], [0, 146]), js(pts));
    const p2 = G.chain([1, 1], [[0, 10], [90, 5], [180, 2]]);
    check('G.chain general', nearPt(p2[0], [11, 1]) && nearPt(p2[1], [11, 6]) && nearPt(p2[2], [9, 6]));
    sameAs('G.chain with no segments is empty', G.chain([1, 1], []), []);
  }
  {
    let bad = 0;
    for (let t = -180; t <= 180; t += 15) {
      const ankle = [12.5, 33];
      const ft = G.foot(ankle, t);
      if (!nearPt(G.ankleFromToe(ft.toe, t), ankle) || !nearPt(G.ankleFromHeel(ft.heel, t), ankle)) bad++;
      const L = C.solve({ hip: [0, 150], torso: 90, leg: { to: G.ankleFromToe([20, 0], t), toe: t } }).legNear;
      if (L.miss === 0 && !nearPt(L.toe, [20, 0])) bad++;
    }
    check('G.ankleFromToe and G.ankleFromHeel invert the foot geometry for every toe angle', bad === 0, bad + ' bad');
  }
  eqPt('G.ankleFromToe: toe tip on the floor with a flat foot', G.ankleFromToe([15, 0], 0), [0, 7]);
  eqPt('G.ankleFromHeel: heel on the floor with a flat foot', G.ankleFromHeel([-5, 0], 0), [0, 7]);
  eqPt('G.ankleFromToe: on the ball of the foot (toe -90)', G.ankleFromToe([-100, 0], -90), [-93, 15]);
  eqPt('G.ankleFlat(x) = [x, 7]', G.ankleFlat(12), [12, 7], 0);
  {
    const sh = G.shoulderFromHip([4, 60], 35, 3, -2), J = C.solve({ hip: [4, 60], torso: 35, shrug: 3, reach: -2 });
    eqPt('G.shoulderFromHip agrees with solve()', sh, J.shoulder);
    eqPt('G.hipFromShoulder inverts it', G.hipFromShoulder(sh, 35, 3, -2), [4, 60]);
    eqPt('G.shoulderFromHip without shrug / reach is the chest', G.shoulderFromHip([4, 60], 35), J.chest);
  }
  eqPt('G.quad midpoint', G.quad([0, 0], [10, 20], [20, 0], 0.5), [10, 10]);
  check('G.quad end points', nearPt(G.quad([1, 2], [9, 9], [5, 6], 0), [1, 2], 0) && nearPt(G.quad([1, 2], [9, 9], [5, 6], 1), [5, 6], 0));
  {
    const p = [1, 2], q = [3, 4];
    G.add(p, q); G.sub(p, q); G.scale(p, 3); G.lerp(p, q, 0.3); G.mid(p, q); G.polar(p, 10, 3); G.rotate(p, 30, q); G.chain(p, [[0, 1]]); G.ik(p, q, 3, 4, 1);
    check('G helpers do not mutate their arguments', p[0] === 1 && p[1] === 2 && q[0] === 3 && q[1] === 4);
  }
}

// ------------------------------------------------------------------------------------------------ easing
{
  let ok = true;
  ['inOut', 'linear', 'in', 'out'].forEach(n => { if (C.ease(n, 0) !== 0 || C.ease(n, 1) !== 1) ok = false; });
  check('ease: end points are exact (0 -> 0, 1 -> 1) for inOut, linear, in, out', ok);
  sameAs('ease: mid values (inOut 0.5, in 0.25, out 0.75, linear 0.5)', [C.ease('inOut', 0.5), C.ease('in', 0.5), C.ease('out', 0.5), C.ease('linear', 0.5)], [0.5, 0.25, 0.75, 0.5], 1e-12);
  eq('ease: inOut is smoothstep 3u^2 - 2u^3', C.ease('inOut', 0.25), 0.15625, 1e-12);
  {
    let mono = true;
    ['inOut', 'linear', 'in', 'out'].forEach(n => { for (let u = 0; u < 1; u += 0.01) if (C.ease(n, u + 0.01) < C.ease(n, u)) mono = false; });
    check('ease: every curve is monotonic', mono);
  }
  check('ease: unknown names act as inOut, u is clamped', C.ease('bounce', 0.25) === C.ease('inOut', 0.25) && C.ease('in', -3) === 0 && C.ease('in', 7) === 1 && C.ease('toString', 0.5) === 0.5);
}

// ---------------------------------------------------------------------------------------------- blending
const P = (extra) => Object.assign({ hip: [0, 94], torso: 90, arm: { a: -90, b: -90 }, leg: { a: -90, b: -90 } }, extra || {});
{
  // linear quantities and IK targets
  const spec = { frames: [
    { at: 0, pose: P({ hip: [0, 100], torso: 90, spine: 0, head: 0, shrug: 0, reach: 0, arm: { to: [20, 120], len: 1 }, leg: { to: [0, 20], toe: 0 } }) },
    { at: 0.5, ease: 'linear', pose: P({ hip: [20, 60], torso: 50, spine: 0.8, head: -30, shrug: 4, reach: -2, arm: { to: [60, 100], len: 0.5 }, leg: { to: [10, 7], toe: 0 } }) }
  ] };
  const s = C.sample(spec, 0.25);
  eqPt('blend: hip blends linearly', s.pose.hip, [10, 80]);
  eq('blend: torso blends linearly', s.pose.torso, 70);
  eq('blend: spine blends linearly', s.pose.spine, 0.4);
  eq('blend: head blends linearly', s.pose.head, -15);
  eq('blend: shrug blends linearly', s.pose.shrug, 2);
  eq('blend: reach blends linearly', s.pose.reach, -1);
  eqPt('blend: IK targets blend linearly in space', s.pose.armNear.to, [40, 110]);
  eqPt('blend: IK leg targets blend linearly in space', s.pose.legFar.to, [5, 13.5]);
  eq('blend: len blends linearly', s.pose.armNear.len, 0.75);
  check('blend: joints are solve(pose)', same(s.joints, C.solve(s.pose), 0));
  const q = C.sample(spec, 0.125);
  eq('blend: ease "linear" arriving at frame 1 (u 0.25 -> k 0.25)', q.pose.torso, 80);
  const back = C.sample(spec, 0.625);                    // closing blend, u = 0.25, frame 0 has default inOut
  eq('blend: the closing blend uses frame 0\'s ease (default inOut, u 0.25 -> k 0.15625)', back.pose.torso, 50 + 40 * 0.15625);
}
{
  // ease ARRIVING at a frame
  const spec = { frames: [
    { at: 0, ease: 'in', pose: P({ hip: [0, 100] }) },
    { at: 0.5, ease: 'out', pose: P({ hip: [100, 100] }) }
  ] };
  eq('ease: frame 1\'s ease ("out") shapes the blend arriving at frame 1', C.sample(spec, 0.25).pose.hip[0], 75);
  eq('ease: frame 0\'s ease ("in") shapes the closing blend arriving back at frame 0', C.sample(spec, 0.75).pose.hip[0], 100 - 25);
}
{
  // FK numeric, no wrap
  const spec = { frames: [
    { at: 0, pose: P({ arm: { a: 170, b: 350 }, leg: { a: -90, b: -90 } }) },
    { at: 0.5, ease: 'linear', pose: P({ arm: { a: -170, b: 10 }, leg: { a: 270, b: -90 } }) },
    { at: 1, same: 0 }
  ] };
  const s = C.sample(spec, 0.25).pose;
  eq('blend FK: 170 -> -170 passes through 0 (numeric, no wrap-around)', s.armNear.a, 0);
  eq('blend FK: 350 -> 10 passes through 180', s.armNear.b, 180);
  eq('blend FK: -90 -> 270 passes through 90 (a full swing, as written)', s.legNear.a, 90);
  eq('blend FK: quarter way', C.sample(spec, 0.125).pose.armNear.a, 170 - 340 * 0.25);
}
{
  // bend from the earlier frame
  const spec = { frames: [
    { at: 0, pose: P({ arm: { to: [30, 120], bend: -1 } }) },
    { at: 0.4, pose: P({ arm: { to: [30, 130], bend: 1 } }) },
    { at: 0.8, pose: P({ arm: { to: [30, 140], bend: 1 } }) }
  ] };
  is('bend: between frames 0 and 1 it is taken from the earlier frame (-1)', C.sample(spec, 0.2).pose.armNear.bend, -1);
  is('bend: still the earlier frame\'s just before frame 1', C.sample(spec, 0.399).pose.armNear.bend, -1);
  is('bend: at frame 1 it is frame 1\'s (+1)', C.sample(spec, 0.4).pose.armNear.bend, 1);
  is('bend: in the closing blend it is the last frame\'s (+1)', C.sample(spec, 0.9).pose.armNear.bend, 1);
  is('bend: back at frame 0 it is frame 0\'s (-1)', C.sample(spec, 1).pose.armNear.bend, -1);
  const j = C.sample(spec, 0.2).joints.armNear;
  is('bend: the solved elbow follows it', Math.sign(cross(j.root, j.end, j.mid)), -1);
}
{
  // hand / toe: nobody gives it -> recomputed at every sample
  const spec = { frames: [
    { at: 0, pose: P({ arm: { a: -90, b: -90 }, leg: { a: -90, b: -90 } }) },
    { at: 0.5, ease: 'linear', pose: P({ arm: { a: 0, b: 90 }, leg: { a: -30, b: -120 } }) },
    { at: 1, same: 0 }
  ] };
  const N = C.normalise(spec);
  check('hand/toe: left out of the normalised poses when no frame gives one', N.frames.every(f => !('hand' in f.pose.armNear) && !('toe' in f.pose.legNear)));
  const s = C.sample(spec, 0.25);
  check('hand/toe: the blended pose has none either', !('hand' in s.pose.armNear) && !('toe' in s.pose.legFar));
  eq('hand: default is recomputed at the sample (= blended forearm angle)', s.joints.armNear.handDeg, 0);
  eq('toe: default is recomputed at the sample (= blended shin angle + 90)', s.joints.legNear.toeDeg, -105 + 90);
}
{
  // hand: some frames give it -> the others are filled with their own default near the neighbour, then blended
  const spec = { frames: [
    { at: 0, pose: P({ arm: { a: -90, b: -90 } }) },                       // own default -90
    { at: 0.25, ease: 'linear', pose: P({ arm: { a: 0, b: 0, hand: 350 } }) },
    { at: 0.5, ease: 'linear', pose: P({ arm: { a: 0, b: 10 } }) },        // own default 10
    { at: 0.75, ease: 'linear', pose: P({ arm: { a: 0, b: -160 } }) }      // own default -160
  ] };
  const N = C.normalise(spec);
  sameAs('hand fill: missing frames get their own default within 180 of the neighbouring value', N.frames.map(f => f.pose.armNear.hand), [270, 350, 370, 200]);
  sameAs('hand fill: near and far arms are filled alike', N.frames.map(f => f.pose.armFar.hand), [270, 350, 370, 200]);
  eq('hand fill: then blended numerically (frame 0 -> 1 half way)', C.sample(spec, 0.125).joints.armNear.handDeg, 310);
  eq('hand fill: blended numerically (frame 2 -> 3 half way)', C.sample(spec, 0.625).joints.armNear.handDeg, 285);
  check('hand fill: a given value is never changed', N.frames[1].pose.armNear.hand === 350);
  check('hand fill: frames at their own time keep their own default direction', nearPt(C.sample(spec, 0).joints.armNear.tip, C.solve(P({ arm: { a: -90, b: -90 } })).armNear.tip) && nearPt(C.sample(spec, 0.5).joints.armNear.tip, C.solve(P({ arm: { a: 0, b: 10 } })).armNear.tip));
}
{
  // toe: IK legs, the usual "give toe: 0 only where it matters" case
  const spec = { frames: [
    { at: 0, pose: P({ hip: [0, 93], leg: { to: [0, 7] } }) },                                // own default ~ 0
    { at: 0.5, ease: 'linear', pose: P({ hip: [-22, 45], torso: 55, leg: { to: [0, 7], toe: 0 } }) },
    { at: 1, same: 0 }
  ] };
  const N = C.normalise(spec);
  const own = C.solve(P({ hip: [0, 93], leg: { to: [0, 7] } })).legNear.toeDeg;
  check('toe fill: IK frames without toe get their own default (shin + 90)', near(N.frames[0].pose.legNear.toe, own) && near(N.frames[2].pose.legNear.toe, own) && Math.abs(own) < 20, js(N.frames.map(f => f.pose.legNear.toe)));
  eq('toe fill: blended numerically', C.sample(spec, 0.25).joints.legNear.toeDeg, own / 2);
  const spec2 = { frames: [
    { at: 0, pose: P({ leg: { a: -90, b: 80, toe: 170 } }) },
    { at: 0.5, pose: P({ leg: { a: -90, b: 100 } }) }                                           // own default 190
  ] };
  eq('toe fill: default is expressed near the neighbour (190, not -170)', C.normalise(spec2).frames[1].pose.legNear.toe, 190);
  const spec3 = { frames: [
    { at: 0, pose: P({ leg: { a: -90, b: 100 } }) },                                            // own default 190 -> near 170
    { at: 0.5, pose: P({ leg: { a: -90, b: 80, toe: -190 } }) }
  ] };
  eq('toe fill: frames before the first given one look at the frame after them', C.normalise(spec3).frames[0].pose.legNear.toe, -170);
}

// ---------------------------------------------------------------------------------------------- sampling
{
  const fr = (at, x, extra) => Object.assign({ at, pose: P({ hip: [x, 94], arm: { to: [x + 20, 120] }, leg: { a: -90, b: -90, toe: 5 } }) }, extra || {});
  const spec = { frames: [fr(0, 0, { label: 'A' }), fr(0.25, 40), fr(0.5, 80, { label: 'C', ease: 'linear' }), { at: 0.6, same: 0, ease: 'linear' }] };
  const N = C.normalise(spec);
  {
    let exact = true;
    N.frames.forEach(f => { if (!same(C.sample(spec, f.at).pose, f.pose, 0)) exact = false; });
    check('sample: exactly at a frame\'s "at" returns exactly that frame\'s pose', exact);
  }
  check('sample: result has pose, joints, index and label', ['pose', 'joints', 'index', 'label'].every(k => k in C.sample(spec, 0.1)));
  sameAs('sample: a "same" frame shows the pose of the frame it points at', N.frames[3].pose, N.frames[0].pose, 0);
  is('sample: normalised "same" frames remember the index they copy', N.frames[3].same, 0);
  eq('sample: last frame below 1 -> the loop closes by blending back to frame 0', C.sample(spec, 0.8).pose.hip[0], 0);
  {
    const s2 = { frames: [fr(0, 0, { ease: 'linear' }), fr(0.6, 60)] };
    const s = C.sample(s2, 0.8);
    eq('sample: closing blend half way between the last frame and frame 0', s.pose.hip[0], 30);
    check('sample: closing blend reports index = last frame, next = 0, u = 0.5', s.index === 1 && s.next === 0 && near(s.u, 0.5));
  }
  sameAs('sample: index is the frame segment the loop is in', [0, 0.1, 0.25, 0.3, 0.5, 0.55, 0.6, 0.9].map(t => C.sample(spec, t).index), [0, 0, 1, 1, 2, 2, 3, 3]);
  sameAs('sample: label is the phase started at or before that frame (carried over unlabelled frames)', [0, 0.1, 0.25, 0.3, 0.5, 0.55, 0.6, 0.9].map(t => C.sample(spec, t).label), ['A', 'A', 'A', 'A', 'C', 'C', 'C', 'C']);
  sameAs('sample: normalised frames carry the effective label', N.frames.map(f => f.label), ['A', 'A', 'C', 'C']);
  {
    const s3 = { frames: [fr(0, 0), fr(0.3, 10, { label: 'Lower' }), fr(0.6, 20, { label: '' }), fr(0.8, 5)] };
    sameAs('sample: an unlabelled first frame continues the last label of the loop; label "" shows nothing', [0.1, 0.4, 0.7, 0.9].map(t => C.sample(s3, t).label), ['', 'Lower', '', '']);
    const s4 = { frames: [fr(0, 0), fr(0.3, 10, { label: 'Lower' }), fr(0.6, 20)] };
    sameAs('sample: label wraps around the loop', [0.1, 0.4, 0.7].map(t => C.sample(s4, t).label), ['Lower', 'Lower', 'Lower']);
    const s5 = { frames: [fr(0, 0), fr(0.5, 10)] };
    is('sample: no labels at all -> ""', C.sample(s5, 0.2).label, '');
  }
  {
    const a = C.sample(spec, 0.37);
    check('sample: t is wrapped into 0..1 (t + 3)', same(C.sample(spec, 3.37).pose, a.pose, 1e-9) && C.sample(spec, 3.37).index === a.index);
    check('sample: negative t wraps (-0.63 is 0.37)', same(C.sample(spec, -0.63).pose, a.pose, 1e-9));
    check('sample: t = 1 is t = 0', same(C.sample(spec, 1).pose, C.sample(spec, 0).pose, 0) && C.sample(spec, 1).index === 0);
    check('sample: t = -1 and t = 250 are t = 0', same(C.sample(spec, -1).pose, N.frames[0].pose, 0) && same(C.sample(spec, 250).pose, N.frames[0].pose, 0));
    check('sample: non-finite t counts as 0', same(C.sample(spec, NaN).pose, N.frames[0].pose, 0) && same(C.sample(spec, Infinity).pose, N.frames[0].pose, 0) && same(C.sample(spec, undefined).pose, N.frames[0].pose, 0));
    eq('sample: reports the wrapped t', C.sample(spec, 7.25).t, 0.25, 1e-9);
  }
  {
    const s6 = { frames: [fr(0, 0), fr(0.5, 50, { ease: 'linear' }), { at: 1, same: 0, ease: 'linear' }] };
    eq('sample: last frame at exactly 1 -> no closing blend, the last segment ends at t = 1', C.sample(s6, 0.75).pose.hip[0], 25);
    is('sample: t just below 1 is still in the last real segment', C.sample(s6, 0.999).index, 1);
    eq('sample: t just below 1 is almost frame 0 again', C.sample(s6, 0.999).pose.hip[0], 0.1, 1e-6);
  }
  {
    const hold = { frames: [fr(0, 0), fr(0.3, 30), { at: 0.7, same: 1 }, { at: 1, same: 0 }] };
    check('sample: a hold between a frame and its "same" copy does not move', [0.3, 0.4, 0.55, 0.699].every(t => near(C.sample(hold, t).pose.hip[0], 30)));
  }
  {
    const one = { frames: [fr(0, 12)] };
    check('sample: a single-frame spec is static', [0, 0.3, 0.99].every(t => same(C.sample(one, t).pose, C.normalise(one).frames[0].pose, 0) && C.sample(one, t).index === 0));
  }
  sameAs('frameTimes: the "at" of every frame', C.frameTimes(spec), [0, 0.25, 0.5, 0.6]);
}

// ---------------------------------------------------------------------------------- registry, normalising
{
  const X = loadCore().C;                       // a private registry
  sameAs('registry: starts empty', X.ids(), []);
  const squat = { duration: 5, focus: ['legs', 'hips'], frames: [
    { at: 0, label: 'Down', pose: { hip: [0, 94], torso: 90, arm: { a: -90, b: -90 }, leg: { to: [0, 7], toe: 0 } } },
    { at: 0.45, key: true, label: 'Up', pose: { hip: [-24, 46], torso: 58, head: -24, arm: { a: -20, b: -5 }, armFar: { a: -30, b: -10, len: 0.9 }, leg: { to: [0, 7], toe: 0 } } },
    { at: 1, same: 0 }
  ] };
  is('registry: register() returns undefined and does not throw', X.register('squat', squat), undefined);
  X.registerAll({ 'b-hang': { frames: [{ at: 0, pose: { hip: [0, 100], torso: 90 } }] }, 'a-plank': { hold: true, frames: [{ at: 0, pose: { hip: [0, 40], torso: 10 } }] } });
  sameAs('registry: ids() is sorted', X.ids(), ['a-plank', 'b-hang', 'squat']);
  check('registry: has()', X.has('squat') && X.has('a-plank') && !X.has('nope') && !X.has('toString'));
  is('registry: get() of an unknown id is undefined', X.get('nope'), undefined);
  const N = X.get('squat');
  check('registry: get() returns the same cached object each time', X.get('squat') === N);
  is('normalised: id', N.id, 'squat');
  sameAs('normalised: defaults filled in (hold, flip, props, guides)', [N.hold, N.flip, N.props, N.guides], [false, false, [], []]);
  is('normalised: duration kept', N.duration, 5);
  sameAs('normalised: focus kept', N.focus, ['legs', 'hips']);
  is('normalised: still defaults to the "at" of the first key frame', N.still, 0.45);
  sameAs('normalised: view defaults to bounds()', N.view, X.bounds('squat'), 0);
  sameAs('normalised: frame fields (at, label, ease, key)', N.frames.map(f => [f.at, f.label, f.ease, f.key]), [[0, 'Down', 'inOut', false], [0.45, 'Up', 'inOut', true], [1, 'Up', 'inOut', false]]);
  check('normalised: "same" resolved to a real pose', same(N.frames[2].pose, N.frames[0].pose, 0) && N.frames[2].pose !== N.frames[0].pose && N.frames[2].same === 0);
  sameAs('normalised: pose defaults filled in', [N.frames[0].pose.spine, N.frames[0].pose.head, N.frames[0].pose.shrug, N.frames[0].pose.reach], [0, 0, 0, 0]);
  check('normalised: arm / leg expanded to near and far, arm / leg removed', ['armNear', 'armFar', 'legNear', 'legFar'].every(k => k in N.frames[0].pose) && !('arm' in N.frames[0].pose) && !('leg' in N.frames[0].pose));
  sameAs('normalised: IK limb = { to, bend, len, toe }', N.frames[0].pose.legNear, { to: [0, 7], bend: 1, len: 1, toe: 0 }, 0);
  sameAs('normalised: FK limb = { a, b, len }', N.frames[0].pose.armNear, { a: -90, b: -90, len: 1 }, 0);
  sameAs('normalised: armFar overrides arm for the far side only', [N.frames[1].pose.armNear, N.frames[1].pose.armFar], [{ a: -20, b: -5, len: 1 }, { a: -30, b: -10, len: 0.9 }], 0);
  check('normalised: deep-frozen', Object.isFrozen(N) && Object.isFrozen(N.frames) && Object.isFrozen(N.frames[0]) && Object.isFrozen(N.frames[0].pose) && Object.isFrozen(N.frames[0].pose.hip) && Object.isFrozen(N.frames[0].pose.legNear.to) && Object.isFrozen(N.view) && Object.isFrozen(N.focus));
  squat.frames[0].pose.hip[1] = 10; squat.duration = 99;
  check('registry: the spec is copied at register time (later edits do not leak in)', X.get('squat').frames[0].pose.hip[1] === 94 && X.get('squat').duration === 5);
  {
    const shared = { hip: [0, 94], torso: 90 };
    X.register('m1', { frames: [{ at: 0, pose: shared }] });
    shared.hip[1] = 50;
    X.register('m2', { frames: [{ at: 0, pose: shared }] });
    check('registry: a pose object reused and edited between register() calls stays separate', X.get('m1').frames[0].pose.hip[1] === 94 && X.get('m2').frames[0].pose.hip[1] === 50);
    X.unregister('m1'); X.unregister('m2');
  }
  X.register('squat', { frames: [{ at: 0, pose: { hip: [1, 2], torso: 3 } }] });
  check('registry: registering an id twice replaces it', X.get('squat').frames.length === 1 && X.get('squat').frames[0].pose.torso === 3 && X.get('squat') !== N && X.ids().length === 3);
  sameAs('normalised: duration 4 and still 0.5 by default', [X.get('squat').duration, X.get('squat').still], [4, 0.5]);
  sameAs('normalised: a limb that is not given lies straight along the torso line (a = b = torso + 180)', X.get('squat').frames[0].pose.armNear, { a: 183, b: 183, len: 1 }, 0);
  is('normalised: hold: true kept', X.get('a-plank').hold, true);
  check('registry: unregister() and clear()', X.unregister('b-hang') === true && !X.has('b-hang') && (X.clear(), X.ids().length === 0));
  throws('registry: register() with a non-string id throws TypeError', () => X.register({ frames: [] }), 'TypeError');
  throws('registry: register() with an empty id throws TypeError', () => X.register('', { frames: [] }), 'TypeError');
  throws('registry: register() without a spec object throws TypeError', () => X.register('x'), 'TypeError');
  check('registry: unknown ids -> sample null, bounds null, frameTimes []', X.sample('nope', 0) === null && X.bounds('nope') === null && same(X.frameTimes('nope'), []));

  const full = {
    duration: 6, hold: true, flip: true, still: 0.3, focus: ['core', 'bogus', 'core', 'arms'],
    view: { x: -10, y: -6, w: 200, h: 150 },
    props: [{ type: 'bar', at: [0, 220] }, { type: 'rings', x: 1 }, { type: 'wall', x: 50, side: 'left' }, { type: 'chair', x: 0, w: 40, h: 45 }, { type: 'box', x: 'a', w: 1, h: 1 }],
    guides: [{ type: 'vline', x: 0, y0: 0, y1: 100, label: 'stack' }, { type: 'zigzag' }, { type: 'label', at: [5, 5], text: 'hi' }, { type: 'arrow', from: [0, 0], to: [10, 10] }, { type: 'hline', y: 5, x0: 0, x1: 9 }],
    frames: [{ at: 0.5, pose: { hip: [5, 94], torso: 90 } }, { at: 0, pose: { hip: [0, 94], torso: 90 } }]
  };
  const F = C.normalise(full);
  sameAs('normalised: explicit duration, hold, flip, still, view kept', [F.duration, F.hold, F.flip, F.still, F.view], [6, true, true, 0.3, { x: -10, y: -6, w: 200, h: 150 }], 0);
  sameAs('normalised: focus keeps known names once', F.focus, ['core', 'arms']);
  sameAs('normalised: props keep valid entries with defaults', F.props, [{ type: 'bar', at: [0, 220] }, { type: 'wall', x: 50, side: 'left' }, { type: 'chair', x: 0, w: 40, h: 45, back: null }], 0);
  sameAs('normalised: guides keep valid entries', F.guides, [{ type: 'vline', x: 0, y0: 0, y1: 100, label: 'stack' }, { type: 'label', at: [5, 5], text: 'hi' }, { type: 'arrow', from: [0, 0], to: [10, 10] }, { type: 'hline', y: 5, x0: 0, x1: 9 }], 0);
  sameAs('normalised: unsorted frames are sorted by at', F.frames.map(f => [f.at, f.pose.hip[0]]), [[0, 0], [0.5, 5]], 0);
  check('normalise(): cached per spec object; a normalised spec passes straight through', C.normalise(full) === F && C.normalise(F) === F);
  check('sample / bounds / frameTimes / lint accept a normalised spec', same(C.sample(F, 0.5).pose, F.frames[1].pose, 0) && same(C.frameTimes(F), [0, 0.5]) && !!C.bounds(F) && Array.isArray(C.lint(F)));
  is('normalise(): undefined for a non-object', C.normalise('x'), undefined);
  is('normalised: an unregistered spec has no id', F.id, undefined);
}

// ------------------------------------------------------------------------------------------------ bounds
{
  const B = C.BODY;
  const pointsOf = J => {
    const r = B.headR, pts = [J.hip, J.chest, J.shoulder, J.neck, J.crown, [J.head[0] - r, J.head[1]], [J.head[0] + r, J.head[1]], [J.head[0], J.head[1] - r], [J.head[0], J.head[1] + r]];
    ['armNear', 'armFar'].forEach(k => pts.push(J[k].root, J[k].mid, J[k].end, J[k].tip));
    ['legNear', 'legFar'].forEach(k => pts.push(J[k].root, J[k].mid, J[k].end, J[k].toe, J[k].heel));
    return pts;
  };
  const inside = (b, p, margin) => p[0] >= b.x + margin - 1e-9 && p[0] <= b.x + b.w - margin + 1e-9 && p[1] >= b.y + margin - 1e-9 && p[1] <= b.y + b.h - margin + 1e-9;
  const spec = { frames: [
    { at: 0, pose: { hip: [0, 94], torso: 90, armNear: { a: -90, b: -90 }, armFar: { a: -100, b: -80 }, leg: { to: [0, 7], toe: 0 } } },
    { at: 0.3, pose: { hip: [-30, 50], torso: 40, head: -30, spine: 0.8, armNear: { a: 0, b: 60 }, armFar: { a: 30, b: 120 }, legNear: { to: [0, 7], toe: 0 }, legFar: { to: [40, 30], toe: -40 } } },
    { at: 0.7, pose: { hip: [20, 110], torso: 120, head: 20, armNear: { a: 100, b: 140 }, armFar: { a: 180, b: 200 }, legNear: { to: [10, 30] }, legFar: { to: [60, 60] } } }
  ] };
  const b = C.bounds(spec);
  check('bounds: returns { x, y, w, h } numbers', b && ['x', 'y', 'w', 'h'].every(k => typeof b[k] === 'number' && isFinite(b[k])) && Object.keys(b).length === 4);
  {
    let out = 0, n = 0, slack = Infinity;
    for (let i = 0; i < 600; i++) {
      pointsOf(C.sample(spec, i / 600).joints).forEach(p => {
        n++;
        if (!inside(b, p, 0)) out++;
        slack = Math.min(slack, p[0] - b.x, b.x + b.w - p[0], p[1] - b.y, b.y + b.h - p[1]);
      });
    }
    check('bounds: contains every joint, hand tip, toe, heel and the whole head circle over 600 samples of the loop (' + n + ' points)', out === 0, out + ' outside');
    check('bounds: about 14 units of padding remain around every point even between its own samples (at least 13.5)', slack >= 13.5, 'smallest margin ' + slack);
  }
  check('bounds: LIMITS.samples is at least 33', C.LIMITS.samples >= 33);
  check('bounds: returns a fresh object each call', C.bounds(spec) !== C.bounds(spec) && same(C.bounds(spec), b, 0));
  {
    // an extreme that only exists in the middle of a blend (arm swinging over the top)
    const swing = { frames: [
      { at: 0, pose: { hip: [0, 94], torso: 90, arm: { a: 0, b: 0 }, leg: { a: -90, b: -90 } } },
      { at: 0.5, ease: 'linear', pose: { hip: [0, 94], torso: 90, arm: { a: 180, b: 180 }, leg: { a: -90, b: -90 } } },
      { at: 1, same: 0, ease: 'linear' }
    ] };
    const sb = C.bounds(swing);
    eq('bounds: catches an extreme that happens between frames (hand tip overhead at y 217, +14)', sb.y + sb.h, 146 + 71 + 14, 0.05);
    eq('bounds: left edge = straight arm backwards - 14', sb.x, -71 - 14);
    eq('bounds: right edge = straight arm forwards + 14', sb.x + sb.w, 71 + 14);
  }
  {
    // exact padding on a static pose that is bigger than the minimum size
    const st = { frames: [{ at: 0, pose: { hip: [0, 94], torso: 90, armNear: { a: 0, b: 0 }, armFar: { a: 180, b: 180 }, leg: { a: -90, b: -90 } } }] };
    sameAs('bounds: union of the joints padded by exactly 14 (static T-pose)', C.bounds(st), { x: -71 - 14, y: -14, w: 142 + 28, h: 175 + 28 }, 1e-9);
  }
  {
    const st = { frames: [{ at: 0, pose: STAND() }] };
    const sb = C.bounds(st);
    eq('bounds: head radius is included (standing: top = crown 175 + 14)', sb.y + sb.h, 189);
    eq('bounds: feet on the floor -> bottom = -14', sb.y, -14);
    eq('bounds: narrower than 110 -> widened to 110', sb.w, 110);
    eq('bounds: the extra width is split equally left and right', sb.x + sb.w / 2, (-10.5 + 15) / 2);
  }
  {
    const hang = { frames: [{ at: 0, pose: { hip: [0, 160], torso: 90, arm: { a: 90, b: 90 }, leg: { a: -90, b: -90 } } }] };
    const hb = C.bounds(hang);
    eq('bounds: a figure hanging clear of the floor still reaches down to y = -6', hb.y, -6);
    eq('bounds: ... and up to its hand tips + 14', hb.y + hb.h, 160 + 52 + 71 + 14);
  }
  {
    const lying = { frames: [{ at: 0, pose: { hip: [0, 12], torso: 180, arm: { a: 0, b: 0 }, leg: { a: 0, b: 0, toe: 90 } } }] };
    const lb = C.bounds(lying);
    eq('bounds: lower than 110 -> made 110 high', lb.h, 110);
    eq('bounds: ... by adding the extra height on top (bottom stays at the lowest point - 14)', lb.y, 12 - 10.5 - 14);
    check('bounds: at least 110 x 110 for a tiny figure', (() => { const tb = C.bounds({ frames: [{ at: 0, pose: { hip: [0, 40], torso: 90, arm: { a: -90, b: 90, len: 0.35 }, leg: { a: 0, b: 180, len: 0.35 } } }] }); return tb.w >= 110 && tb.h >= 110; })());
  }
  {
    const base = { frames: [{ at: 0, pose: STAND() }] };
    const withBar = C.bounds(Object.assign({}, base, { props: [{ type: 'bar', at: [120, 230] }] }));
    check('bounds: includes props (bar box + 14)', near(withBar.x + withBar.w, 122.5 + 14) && near(withBar.y + withBar.h, 232.5 + 14));
    const withBox = C.bounds(Object.assign({}, base, { props: [{ type: 'box', x: -100, w: 40, h: 30 }] }));
    eq('bounds: includes props (box left edge - 14)', withBox.x, -114);
    const withWall = C.bounds(Object.assign({}, base, { props: [{ type: 'wall', x: -30, side: 'left' }] }));
    check('bounds: includes a wall (8 thick on its solid side, 240 high)', withWall.x <= -38 - 14 + 1e-9 && near(withWall.y + withWall.h, 254), js(withWall));
    const wide = C.bounds({ frames: base.frames, props: [{ type: 'wall', x: -30, side: 'left' }, { type: 'wall', x: 90, side: 'right' }] });
    sameAs('bounds: two walls, exact extents', wide, { x: -52, y: -14, w: 164, h: 268 }, 1e-9);
    const withGuides = C.bounds(Object.assign({}, base, { guides: [{ type: 'vline', x: 90, y0: 0, y1: 240 }, { type: 'hline', y: 50, x0: -80, x1: 0 }, { type: 'label', at: [0, 260], text: 'x' }, { type: 'arrow', from: [0, 0], to: [130, 10] }] }));
    check('bounds: includes every guide', near(withGuides.x, -94) && near(withGuides.x + withGuides.w, 144) && near(withGuides.y + withGuides.h, 274));
    const all = { frames: base.frames, props: [{ type: 'bar', at: [0, 230] }, { type: 'wall', x: 60, side: 'right' }, { type: 'box', x: -90, w: 30, h: 40 }, { type: 'chair', x: -60, w: 40, h: 45, back: 'left' }, { type: 'table', x: 70, w: 60, h: 75 }, { type: 'parallettes', x: 20, h: 25 }, { type: 'mat', x: -120, w: 300 }, { type: 'doorframe', x: 190 }] };
    const ab = C.bounds(all);
    check('bounds: every prop box lies inside with 14 to spare', all.props.every(p => { const pb = C.propBox(p); return inside(ab, [pb.x0, pb.y0], p.type === 'mat' ? 0 : 0) && inside(ab, [pb.x1, pb.y1], 14) && pb.x0 - ab.x >= 14 - 1e-9; }));
    const viewSpec = Object.assign({}, base, { view: { x: 0, y: 0, w: 10, h: 10 } });
    sameAs('bounds: an explicit view does not change bounds()', C.bounds(viewSpec), C.bounds(base), 0);
  }
}

// ----------------------------------------------------------------------------------------------- propBox
{
  sameAs('propBox bar: radius 2.5 around its centre', C.propBox({ type: 'bar', at: [10, 220] }), { x0: 7.5, y0: 217.5, x1: 12.5, y1: 222.5 }, 0);
  sameAs('propBox wall, solid side right', C.propBox({ type: 'wall', x: 40, side: 'right' }), { x0: 40, y0: 0, x1: 48, y1: 240 }, 0);
  sameAs('propBox wall, solid side left', C.propBox({ type: 'wall', x: 40, side: 'left' }), { x0: 32, y0: 0, x1: 40, y1: 240 }, 0);
  sameAs('propBox box', C.propBox({ type: 'box', x: 5, w: 40, h: 30 }), { x0: 5, y0: 0, x1: 45, y1: 30 }, 0);
  sameAs('propBox chair without a back', C.propBox({ type: 'chair', x: 5, w: 40, h: 45, back: null }), { x0: 5, y0: 0, x1: 45, y1: 45 }, 0);
  sameAs('propBox chair with a back (40 above the seat)', C.propBox({ type: 'chair', x: 5, w: 40, h: 45, back: 'left' }), { x0: 5, y0: 0, x1: 45, y1: 85 }, 0);
  sameAs('propBox table', C.propBox({ type: 'table', x: -20, w: 80, h: 75 }), { x0: -20, y0: 0, x1: 60, y1: 75 }, 0);
  sameAs('propBox parallettes', C.propBox({ type: 'parallettes', x: 10, h: 20 }), { x0: 1, y0: 0, x1: 19, y1: 22.5 }, 0);
  sameAs('propBox mat', C.propBox({ type: 'mat', x: -50, w: 180 }), { x0: -50, y0: 0, x1: 130, y1: 2.5 }, 0);
  sameAs('propBox doorframe: floor to 205', C.propBox({ type: 'doorframe', x: 30 }), { x0: 27.5, y0: 0, x1: 32.5, y1: 205 }, 0);
  check('propBox: null for unknown or malformed props', C.propBox({ type: 'rings', x: 0 }) === null && C.propBox({ type: 'box', x: 0, w: NaN, h: 3 }) === null && C.propBox(null) === null && C.propBox({ type: 'bar' }) === null);
  check('PROPS lists the eight prop types', same(Array.from(C.PROPS).sort(), ['bar', 'box', 'chair', 'doorframe', 'mat', 'parallettes', 'table', 'wall']));
}

// -------------------------------------------------------------------------------------------------- lint
{
  const clean = () => ({ duration: 4, frames: [
    { at: 0, pose: { hip: [0, 94], torso: 90, arm: { to: [20, 100] }, leg: { a: -90, b: -90 } } },
    { at: 0.5, pose: { hip: [0, 94], torso: 90, arm: { to: [40, 120] }, leg: { a: -90, b: -90 } } }
  ] });
  const mod = fn => { const s = clean(); fn(s); return s; };
  const find = (list, level, re) => list.filter(f => f.level === level && re.test(f.msg));
  const expect = (name, spec, level, re, count) => {
    let list;
    try { list = C.lint(spec); } catch (e) { check(name, false, 'lint threw ' + e); return []; }
    const hits = find(list, level, re);
    check(name, count === undefined ? hits.length >= 1 : hits.length === count, 'findings: ' + js(list));
    return list;
  };
  const none = (name, spec, re) => {
    const list = C.lint(spec);
    check(name, list.filter(f => !re || re.test(f.msg)).length === 0, 'findings: ' + js(list));
  };

  none('lint: a clean spec has no findings', clean());
  check('lint: findings are { level, msg } objects', C.lint(mod(s => { s.duration = 40; })).every(f => (f.level === 'warn' || f.level === 'error') && typeof f.msg === 'string' && Object.keys(f).length === 2));

  // ---- errors
  expect('lint error: no frames (missing)', {}, 'error', /no frames/, 1);
  expect('lint error: no frames (empty array)', { frames: [] }, 'error', /no frames/, 1);
  expect('lint error: frames unsorted', mod(s => { s.frames.push({ at: 0.3, same: 0 }); }), 'error', /frames unsorted: frame 2 \(at 0\.3\) comes after frame 1 \(at 0\.5\)/, 1);
  expect('lint error: first frame not at 0', mod(s => { s.frames[0].at = 0.1; }), 'error', /first frame must be at 0 \(frame 0 is at 0\.1\)/, 1);
  expect('lint error: a pose without hip', mod(s => { delete s.frames[1].pose.hip; }), 'error', /frame 1: pose has no hip/, 1);
  expect('lint error: a pose without torso', mod(s => { delete s.frames[0].pose.torso; }), 'error', /frame 0: pose has no torso/, 1);
  expect('lint error: non-finite number (hip NaN)', mod(s => { s.frames[0].pose.hip = [NaN, 94]; }), 'error', /frame 0: hip\[0\] is not a finite number \(got NaN\)/, 1);
  expect('lint error: non-finite number (torso Infinity)', mod(s => { s.frames[1].pose.torso = Infinity; }), 'error', /frame 1: torso is not a finite number \(got Infinity\)/, 1);
  expect('lint error: non-finite number (IK target)', mod(s => { s.frames[1].pose.arm.to = [10, 'x']; }), 'error', /frame 1: arm\.to\[1\] is not a finite number/, 1);
  expect('lint error: non-finite number (FK angle)', mod(s => { s.frames[0].pose.leg.b = NaN; }), 'error', /frame 0: leg\.b is not a finite number/, 1);
  expect('lint error: non-finite number (len, spine, head, hand)', mod(s => { s.frames[0].pose.arm.len = NaN; s.frames[0].pose.spine = 'a'; s.frames[0].pose.head = null; s.frames[0].pose.arm.hand = Infinity; }), 'error', /is not a finite number/, 4);
  expect('lint error: non-finite number (at)', mod(s => { s.frames[1].at = NaN; }), 'error', /frame 1: at is not a finite number/, 1);
  expect('lint error: at outside 0..1', mod(s => { s.frames[1].at = 1.2; }), 'error', /frame 1: at = 1\.2 is outside 0\.\.1/, 1);
  expect('lint error: a limb switching between IK and FK across frames', mod(s => { s.frames[1].pose.armNear = { a: 0, b: 0 }; }), 'error', /^armNear switches between IK and FK \(IK in frame 0; FK in frame 1\): a limb must use one mode in every frame$/, 1);
  {
    const list = expect('lint error: ... said once when the near and the far limb switch alike', mod(s => { s.frames[1].pose.arm = { a: 0, b: 0 }; }), 'error', /^armNear \+ armFar switch between IK and FK \(IK in frame 0; FK in frame 1\)/, 1);
    check('lint error: ... and nothing else is reported for it', list.length === 1, js(list));
  }
  expect('lint error: IK / FK switching on a leg, several frames listed', mod(s => { s.frames[0].pose.legFar = { to: [0, 7] }; s.frames.push({ at: 0.8, pose: Object.assign({}, s.frames[0].pose, { legFar: { to: [5, 7] } }) }); }), 'error', /^legFar switches between IK and FK \(IK in frames 0, 2; FK in frame 1\)/, 1);
  expect('lint error: a "same" index that does not exist', mod(s => { s.frames.push({ at: 1, same: 7 }); }), 'error', /frame 2: same: 7 does not exist \(frame indices run 0\.\.2\)/, 1);
  expect('lint error: a "same" index that is not an integer', mod(s => { s.frames.push({ at: 1, same: 'first' }); }), 'error', /frame 2: same: "first" does not exist/, 1);
  expect('lint error: a "same" that points at itself', mod(s => { s.frames.push({ at: 1, same: 2 }); }), 'error', /frame 2: same: 2 points at itself/, 1);
  expect('lint error: a "same" cycle', mod(s => { s.frames.push({ at: 0.8, same: 3 }, { at: 1, same: 2 }); }), 'error', /never reaches a frame that has a pose/, 2);
  expect('lint error: unknown prop type', mod(s => { s.props = [{ type: 'bar', at: [0, 200] }, { type: 'rings', x: 0 }]; }), 'error', /props\[1\]: unknown prop type "rings"/, 1);
  expect('lint error: malformed prop', mod(s => { s.props = [{ type: 'box', x: 0, w: -5, h: 'tall' }, { type: 'wall', x: 3 }, { type: 'bar', at: 5 }]; }), 'error', /props\[\d\] \((box|wall|bar)\)/, 4);
  expect('lint error: unknown guide type', mod(s => { s.guides = [{ type: 'circle' }]; }), 'error', /guides\[0\]: unknown guide type "circle"/, 1);
  expect('lint error: malformed guide', mod(s => { s.guides = [{ type: 'vline', x: 0, y0: 0 }, { type: 'label', at: [0, 0] }, { type: 'arrow', from: [0, 0], to: [1] }]; }), 'error', /guides\[\d\] \((vline|label|arrow)\)/, 3);
  expect('lint error: frame with neither pose nor same', mod(s => { s.frames.push({ at: 1 }); }), 'error', /frame 2: has neither pose nor same/, 1);
  expect('lint error: frame that is not an object', mod(s => { s.frames.push(7); }), 'error', /frame 2 is not an object/, 1);
  expect('lint error: limb with neither to nor a/b', mod(s => { s.frames[0].pose.leg = { len: 0.5 }; }), 'error', /frame 0: leg has neither to \(IK\) nor a and b \(FK\)/, 1);
  expect('lint error: FK limb without b', mod(s => { delete s.frames[0].pose.leg.b; }), 'error', /frame 0: leg FK needs both a and b/, 1);
  expect('lint error: bend that is not +1 / -1', mod(s => { s.frames[0].pose.arm.bend = 0; }), 'error', /frame 0: arm\.bend must be \+1 or -1 \(got 0\)/, 1);
  expect('lint error: bad duration', mod(s => { s.duration = 0; }), 'error', /duration is not a positive finite number/, 1);
  expect('lint error: bad view', mod(s => { s.view = { x: 0, y: 0, w: 0, h: 10 }; }), 'error', /view must be \{ x, y, w, h \}/, 1);
  expect('lint error: unknown exercise id', 'no-such-exercise', 'error', /unknown exercise id "no-such-exercise"/, 1);
  expect('lint error: spec that is not an object', 42, 'error', /spec is not an object/, 1);

  // ---- warnings
  {
    const list = expect('lint warn: IK miss over 1.5 says which frame, which limb and by how much',
      mod(s => { s.frames[1].pose.armNear = { to: [70, 146] }; }), 'warn', /^frame 1 \(at 0\.5\): armNear IK target is out of reach by 8\.01 /, 1);
    check('lint warn: IK miss is reported once per affected limb only', find(list, 'warn', /out of reach/).length === 1 && list.length === 1, js(list));
  }
  expect('lint warn: IK miss on a leg (hip named as the root)', mod(s => { s.frames.forEach(f => { f.pose.leg = { to: [0, 0], toe: 0 }; }); s.frames[0].pose.hip = [0, 94]; s.frames[1].pose.hip = [0, 94]; }), 'warn', /^frame 0 \(at 0\): legNear \+ legFar IK target is out of reach by 7\.01 \(the target is 94 from the hip at \[0, 94\]; a straight leg reaches 87\)$/, 1);
  expect('lint warn: IK target too close', mod(s => { s.frames[0].pose.armNear = { to: [0, 146] }; }), 'warn', /frame 0 \(at 0\): armNear IK target is too close by 2\.01/, 1);
  none('lint: an IK miss of 1.4 is not reported', mod(s => { s.frames[1].pose.arm = { to: [63.39, 146] }; }));
  expect('lint warn: an IK miss of 1.6 is reported', mod(s => { s.frames[1].pose.armNear = { to: [63.59, 146] }; }), 'warn', /out of reach by 1\.6 /, 1);
  expect('lint warn: IK miss that only happens BETWEEN frames (too close)', mod(s => { s.frames[0].pose.armNear = { to: [60, 146] }; s.frames[1].pose.armNear = { to: [-60, 146] }; }), 'warn', /^between frames 0 and 1 \(worst at t = 0\.25\): armNear IK target is too close by 2\.01/, 1);
  expect('lint warn: IK miss that only happens BETWEEN frames (out of reach)', { frames: [
    { at: 0, pose: { hip: [0, 94], torso: 90, armNear: { to: [-20, 94] }, armFar: { a: 0, b: 0 }, leg: { a: -90, b: -90 } } },
    { at: 0.5, pose: { hip: [0, 94], torso: -90, armNear: { to: [-20, 94] }, armFar: { a: 0, b: 0 }, leg: { a: 90, b: 90, toe: 90 } } },
    { at: 1, same: 0 }
  ] }, 'warn', /^between frames 0 and 1 \(worst at t = 0\.25\): armNear IK target is out of reach by 10\.01/, 1);

  {
    const low = mod(s => { s.frames[1].pose.hip = [0, 90]; });
    const list = expect('lint warn: a foot more than 1.5 below the floor', low, 'warn', /^frame 1 \(at 0\.5\): legNear \+ legFar (toe|heel) is 4 below the floor \(y = -4\), also its (toe|heel)/, 1);
    check('lint warn: ... both legs alike are reported in one finding', list.length === 1, js(list));
  }
  {
    const list = expect('lint warn: one foot below the floor names just that leg', mod(s => { s.frames[1].pose.legFar = { a: -90, b: -90, toe: -30 }; s.frames[0].pose.legFar = { a: -90, b: -90, toe: 0 }; }), 'warn', /^frame 1 \(at 0\.5\): legFar toe is 6\.56 below the floor \(y = -6\.56\)/, 1);
    check('lint warn: ... and the other leg is not mentioned', list.length === 1 && !/legNear/.test(list[0].msg), js(list));
  }
  none('lint: a foot 1.4 below the floor is not reported', mod(s => { s.frames.forEach(f => { f.pose.hip = [0, 92.6]; }); }));
  expect('lint warn: a foot 1.6 below the floor is reported', mod(s => { s.frames.forEach(f => { f.pose.hip = [0, 92.4]; }); }), 'warn', /legNear \+ legFar (toe|heel) is 1\.6 below the floor/, 2);
  expect('lint warn: a toe dug into the floor under a leaning shin comes with the toe hint', mod(s => { s.frames.forEach(f => { f.pose.hip = [-22, 45]; f.pose.torso = 55; f.pose.leg = { to: [0, 7] }; f.pose.arm = { a: 0, b: 0 }; }); }), 'warn', /^frame 0 \(at 0\): legNear \+ legFar toe is [\d.]+ below the floor \(y = -[\d.]+\); give the leg a toe angle/, 1);
  expect('lint warn: a hand tip more than 1.5 below the floor (with the hand hint)', { frames: [{ at: 0, pose: { hip: [0, 45], torso: 15, arm: { to: [50, 0] }, leg: { to: [-70, 15], toe: -90 } } }] }, 'warn', /^frame 0 \(at 0\): armNear \+ armFar hand tip is 8\.\d+ below the floor \(y = -8\.\d+\); give the arm a hand angle/, 1);
  none('lint: the same plank with hand: 0 is clean', { frames: [{ at: 0, pose: { hip: [0, 45], torso: 15, arm: { to: [50, 0], hand: 0 }, leg: { to: [-70, 15], toe: -90 } } }] });
  expect('lint warn: the head more than 1.5 below the floor', { frames: [{ at: 0, pose: { hip: [0, 70], torso: -90, arm: { a: 0, b: 0 }, leg: { a: 90, b: 90, toe: 90 } } }] }, 'warn', /frame 0 \(at 0\): head is 11 below the floor \(y = -11\)/, 1);
  none('lint: an arm swinging well above the floor gives no "between frames" finding', { frames: [
    { at: 0, pose: { hip: [0, 94], torso: 90, arm: { a: 0, b: 0 }, leg: { a: -90, b: -90 } } },
    { at: 0.5, pose: { hip: [0, 94], torso: 90, arm: { a: -180, b: -180 }, leg: { a: -90, b: -90 } } },
    { at: 1, same: 0 }
  ] });
  expect('lint warn: a hand that swings through the floor BETWEEN frames', { frames: [
    { at: 0, pose: { hip: [0, 10], torso: 90, arm: { a: 0, b: 0 }, leg: { a: 0, b: 0, toe: 90 } } },
    { at: 0.5, pose: { hip: [0, 10], torso: 90, arm: { a: -180, b: -180 }, leg: { a: 0, b: 0, toe: 90 } } },
    { at: 1, same: 0 }
  ] }, 'warn', /^between frames 0 and 1 \(worst at t = 0\.25\): armNear \+ armFar hand tip dips 9 below the floor \(y = -9\)$/, 1);
  {
    // a problem that already exists at a frame is not repeated as a "between frames" finding
    const list = C.lint(mod(s => { s.frames[1].pose.armNear = { to: [70, 146] }; s.frames.push({ at: 1, same: 0 }); }));
    check('lint: what is already wrong at a frame is not repeated as a "between frames" finding', list.length === 1 && /^frame 1 /.test(list[0].msg), js(list));
  }

  {
    const flip = mod(s => { s.frames[0].pose.arm = { to: [30, 120], bend: -1 }; s.frames[1].pose.arm = { to: [30, 120], bend: 1 }; });
    const list = expect('lint warn: bend changing between consecutive frames', flip, 'warn', /^frames 0 -> 1: armNear \+ armFar bend changes from -1 to \+1, so the elbow jumps \d+(\.\d+)? units when the loop reaches frame 1/, 1);
    check('lint warn: ... also for the closing pair (last -> first)', find(list, 'warn', /bend changes/).length === 2 && find(list, 'warn', /^frames 1 -> 0: armNear \+ armFar bend changes from \+1 to -1/).length === 1 && list.length === 2, js(list));
  }
  expect('lint warn: bend changing on one arm names just that arm', mod(s => { s.frames[0].pose.armNear = { to: [30, 120], bend: -1 }; s.frames[1].pose.armNear = { to: [30, 120], bend: 1 }; s.frames.push({ at: 1, same: 0 }); }), 'warn', /^frames 0 -> 1: armNear bend changes from -1 to \+1, so the elbow jumps/, 1);
  expect('lint warn: bend changing on a leg names the knee', mod(s => { s.frames[0].pose.leg = { to: [10, 40], bend: 1, toe: 0 }; s.frames[1].pose.leg = { to: [10, 40], bend: -1, toe: 0 }; }), 'warn', /^frames 0 -> 1: legNear \+ legFar bend changes from \+1 to -1, so the knee jumps/, 1);
  none('lint: a bend change while the limb is straight is silent', mod(s => { s.frames[0].pose.arm = { to: [62, 146], bend: -1 }; s.frames[1].pose.arm = { to: [62, 146], bend: 1 }; }));
  none('lint: no bend warning when "same" closes the loop', mod(s => { s.frames[0].pose.arm = { to: [30, 120], bend: 1 }; s.frames[1].pose.arm = { to: [40, 120], bend: 1 }; s.frames.push({ at: 1, same: 0 }); }));

  expect('lint warn: duration below 1.5', mod(s => { s.duration = 1; }), 'warn', /duration 1 is outside 1\.5\.\.12 seconds/, 1);
  expect('lint warn: duration above 12', mod(s => { s.duration = 20; }), 'warn', /duration 20 is outside 1\.5\.\.12 seconds/, 1);
  none('lint: durations 1.5 and 12 are fine', mod(s => { s.duration = 1.5; }));
  none('lint: duration 12 is fine', mod(s => { s.duration = 12; }));
  expect('lint warn: unknown focus name', mod(s => { s.focus = ['core', 'abs']; }), 'warn', /unknown focus name "abs" \(known: arms, shoulders, chest, back, core, hips, legs, wrists\)/, 1);
  none('lint: every known focus name is accepted', mod(s => { s.focus = ['arms', 'shoulders', 'chest', 'back', 'core', 'hips', 'legs', 'wrists']; }));
  expect('lint warn: spine outside -1..1', mod(s => { s.frames[0].pose.spine = 1.4; }), 'warn', /frame 0: spine = 1\.4 is outside -1\.\.1/, 1);
  expect('lint warn: shrug outside -6..8', mod(s => { s.frames[1].pose.shrug = -7; }), 'warn', /frame 1: shrug = -7 is outside -6\.\.8/, 1);
  expect('lint warn: reach outside -5..6', mod(s => { s.frames[1].pose.reach = 6.5; }), 'warn', /frame 1: reach = 6\.5 is outside -5\.\.6/, 1);
  expect('lint warn: len outside 0.35..1', mod(s => { s.frames[0].pose.leg.len = 0.2; }), 'warn', /frame 0: leg\.len = 0\.2 is outside 0\.35\.\.1/, 1);
  expect('lint warn: len above 1', mod(s => { s.frames[0].pose.leg.len = 1.2; }), 'warn', /frame 0: leg\.len = 1\.2 is outside 0\.35\.\.1/, 1);
  none('lint: range limits themselves are fine', mod(s => { Object.assign(s.frames[0].pose, { spine: 1, shrug: 8, reach: -5 }); Object.assign(s.frames[1].pose, { spine: -1, shrug: -6, reach: 6 }); s.frames[0].pose.leg.len = 0.35; }));

  // ---- further warnings (more specific than the contract)
  expect('lint warn: unknown pose property with a suggestion', mod(s => { s.frames[0].pose.sholder = 3; }), 'warn', /frame 0: pose: unknown property "sholder" is ignored/, 1);
  expect('lint warn: unknown pose property "arms" suggests "arm"', mod(s => { s.frames[0].pose.arms = { a: 0, b: 0 }; }), 'warn', /unknown property "arms" is ignored \(did you mean "arm"\?\)/, 1);
  expect('lint warn: toe on an arm', mod(s => { s.frames[0].pose.arm.toe = 0; }), 'warn', /frame 0: arm: unknown property "toe" is ignored/, 1);
  expect('lint warn: unknown spec property', mod(s => { s.prop = []; }), 'warn', /spec: unknown property "prop" is ignored \(did you mean "props"\?\)/, 1);
  none('lint: properties starting with _ are private notes', mod(s => { s._note = 'x'; s.frames[0]._why = 'y'; s.frames[0].pose._c = 1; }));
  expect('lint warn: unknown ease', mod(s => { s.frames[1].ease = 'bounce'; }), 'warn', /frame 1: unknown ease "bounce"/, 1);
  expect('lint warn: two frames at the same time', mod(s => { s.frames.push({ at: 0.5, same: 0 }); }), 'warn', /frames 1 and 2 are both at 0\.5/, 1);
  expect('lint warn: a last frame at 1 that does not match frame 0', mod(s => { s.frames.push({ at: 1, same: 1 }); }), 'warn', /the last frame is at 1 but does not match frame 0/, 1);
  none('lint: { at: 1, same: 0 } is the clean way to close', mod(s => { s.frames.push({ at: 1, same: 0 }); }));
  expect('lint warn: an angle turning more than 180 degrees in one segment', mod(s => { s.frames[0].pose.leg = { a: -90, b: -90 }; s.frames[1].pose.leg = { a: 270, b: -90 }; }), 'warn', /^frames 0 -> 1: legNear \+ legFar angle a turns 360 degrees \(-90 to 270\)/, 1);
  expect('lint warn: a hand angle spinning on one arm', mod(s => { s.frames[0].pose.armNear = { a: 0, b: 0, hand: 0 }; s.frames[1].pose.armNear = { a: 0, b: 0, hand: 270 }; s.frames.push({ at: 1, same: 0 }); }), 'warn', /^frames 0 -> 1: armNear hand angle turns 270 degrees \(0 to 270\)/, 1);
  none('lint: a turn of exactly 180 degrees is fine', mod(s => { s.frames[0].pose.arm = { a: -90, b: -90 }; s.frames[1].pose.arm = { a: 90, b: 90 }; }), /turns/);
  expect('lint warn: torso spin', mod(s => { s.frames[1].pose.torso = 450; }), 'warn', /frames 0 -> 1: torso turns 360 degrees/, 1);
  expect('lint warn: a limb given in some frames only', mod(s => { delete s.frames[1].pose.arm; }), 'warn', /^armNear \+ armFar are not given in frame 1 but are in others; there they are drawn straight along the torso line$/, 1);
  expect('lint warn: one limb given in some frames only', mod(s => { s.frames[0].pose.legFar = { a: -90, b: -90 }; delete s.frames[0].pose.leg; s.frames[0].pose.legNear = { a: -90, b: -90 }; s.frames[1].pose = { hip: [0, 94], torso: 90, arm: { to: [40, 120] }, legNear: { a: -90, b: -90 } }; }), 'warn', /^legFar is not given in frame 1 but is in others; there it is drawn straight along the torso line$/, 1);
  expect('lint warn: pose and same on one frame', mod(s => { s.frames[1].same = 0; }), 'warn', /frame 1: has both pose and same/, 1);
  expect('lint warn: still outside 0..1', mod(s => { s.still = 1.5; }), 'warn', /still = 1\.5 is outside 0\.\.1/, 1);

  {
    const list = C.lint(mod(s => { s.duration = 99; s.focus = ['x']; delete s.frames[0].pose.hip; s.frames[1].pose.spine = 5; s.props = [{ type: '?' }]; }));
    const firstWarn = list.findIndex(f => f.level === 'warn'), lastErr = list.map(f => f.level).lastIndexOf('error');
    check('lint: errors are listed before warnings', firstWarn > lastErr && lastErr >= 1, js(list.map(f => f.level)));
  }
  {
    const X = loadCore().C;
    X.register('good', clean());
    X.register('bad', mod(s => { s.duration = 99; }));
    X.register('worse', { frames: [] });
    const all = X.lintAll();
    check('lintAll: lists only the ids that have findings', same(Object.keys(all).sort(), ['bad', 'worse']) && all.bad.length === 1 && all.bad[0].level === 'warn' && all.worse[0].level === 'error', js(all));
    sameAs('lint(id) of a clean registered exercise is []', X.lint('good'), []);
    X.unregister('bad'); X.unregister('worse');
    sameAs('lintAll: {} when everything is clean', X.lintAll(), {});
  }
}

// -------------------------------------------------------------------------------------------- robustness
{
  const junkPoses = [undefined, null, 5, 'x', [], {}, { hip: 'a', torso: 'b' }, { hip: [NaN, 1], torso: NaN, spine: NaN, head: Infinity, shrug: 'x', reach: {}, arm: 7, leg: [] },
    { hip: [0, 94], torso: 90, arm: { to: [NaN, 3] }, leg: { a: NaN } }, { hip: [0, 94], torso: 90, arm: { to: [1, 2], bend: 'left', len: -4 }, leg: { b: 20, len: NaN, toe: 'x' } },
    { hip: [0, 94], torso: 90, arm: { to: [0, 146], len: 0 }, leg: { to: [0, 94] } }];
  let threw = null, finite = true;
  junkPoses.forEach(p => { try { if (!allFinite(C.solve(p))) finite = false; } catch (e) { threw = threw || e; } });
  check('robust: solve() never throws on junk poses', !threw, String(threw));
  check('robust: solve() always returns finite numbers', finite);
  sameAs('robust: a pose without hip / torso is drawn standing at [0, 94]', [C.solve({}).hip, C.solve({}).torsoDeg], [[0, 94], 90], 0);
  sameAs('robust: FK with only a (or only b) is drawn straight', [C.solve({ hip: [0, 94], torso: 90, arm: { a: 0 } }).armNear.end, C.solve({ hip: [0, 94], torso: 90, arm: { b: 90 } }).armNear.end], [[62, 146], [0, 208]], 1e-9);

  const X = loadCore().C;
  const broken = {
    empty: {},
    noFrames: { frames: [] },
    junkFrames: { frames: [null, 3, 'x', {}, { at: 'a' }, { at: 0.5, pose: 9 }] },
    unsorted: { frames: [{ at: 0.8, pose: { hip: [80, 94], torso: 90 } }, { at: 0.2, pose: { hip: [20, 94], torso: 90 } }, { at: 0.5, pose: { hip: [50, 94], torso: 90 } }] },
    lateStart: { frames: [{ at: 0.2, ease: 'linear', pose: { hip: [0, 94], torso: 90 } }, { at: 0.7, pose: { hip: [100, 94], torso: 90 } }] },
    cycle: { frames: [{ at: 0, same: 1 }, { at: 0.5, same: 0 }] },
    selfSame: { frames: [{ at: 0, same: 0 }] },
    badSame: { frames: [{ at: 0, pose: { hip: [0, 94], torso: 90 } }, { at: 0.5, same: 12 }, { at: 0.7, same: -1 }, { at: 0.9, same: 1.5 }] },
    nonFinite: { duration: NaN, still: Infinity, view: { x: NaN }, frames: [{ at: NaN, pose: { hip: [NaN, Infinity], torso: NaN, arm: { to: [Infinity, 0] }, leg: { a: NaN, b: NaN } } }, { at: Infinity, pose: { hip: [0, 0], torso: 1e9 } }] },
    mixed: { frames: [
      { at: 0, pose: { hip: [0, 94], torso: 90, arm: { to: [30, 120] }, leg: { a: -70, b: -110 } } },
      { at: 0.5, pose: { hip: [0, 94], torso: 90, arm: { a: 20, b: 80 }, leg: { to: [10, 20], toe: 0 } } },
      { at: 1, same: 0 }
    ] },
    dupTimes: { frames: [{ at: 0, pose: { hip: [0, 94], torso: 90 } }, { at: 0, pose: { hip: [5, 94], torso: 90 } }, { at: 1, pose: { hip: [9, 94], torso: 90 } }, { at: 1, same: 0 }] },
    junkProps: { props: 'x', guides: 7, focus: 3, frames: [{ at: 0, pose: { hip: [0, 94], torso: 90 } }] },
    junkProps2: { props: [null, 4, { type: 'bar' }, { type: 'wall', x: 'q' }, {}], guides: [null, { type: 'label' }, { type: 'vline' }], focus: [1, null, 'core'], frames: [{ at: 0, pose: { hip: [0, 94], torso: 90 } }] }
  };
  Object.keys(broken).forEach(id => X.register(id, broken[id]));
  {
    let bad = '';
    Object.keys(broken).forEach(id => {
      try {
        for (let i = -3; i <= 40; i++) {
          const s = X.sample(id, i / 37);
          if (!s || !allFinite(s.pose) || !allFinite(s.joints) || typeof s.label !== 'string' || !Number.isInteger(s.index)) { bad = bad || id + ' (bad sample at ' + i + ')'; }
        }
        const b = X.bounds(id);
        if (!allFinite(b) || !(b.w >= 110) || !(b.h >= 110)) bad = bad || id + ' (bounds)';
        if (!Array.isArray(X.frameTimes(id)) || !X.get(id) || !Array.isArray(X.lint(id))) bad = bad || id + ' (api)';
        if (!allFinite(X.get(id).view)) bad = bad || id + ' (view)';
      } catch (e) { bad = bad || id + ' threw ' + e; }
    });
    check('robust: sample(), bounds(), frameTimes(), get() and lint() never throw on ' + Object.keys(broken).length + ' broken registered specs and return finite numbers', !bad, bad);
    noThrow('robust: lintAll() over the broken specs', () => X.lintAll());
    check('robust: every broken spec except the clean-looking ones has lint errors', ['empty', 'noFrames', 'junkFrames', 'unsorted', 'lateStart', 'cycle', 'selfSame', 'badSame', 'nonFinite', 'mixed', 'junkProps', 'junkProps2'].every(id => X.lint(id).some(f => f.level === 'error')), js(Object.keys(broken).filter(id => !X.lint(id).some(f => f.level === 'error'))));
  }
  sameAs('robust: unsorted frames are played in time order', X.frameTimes('unsorted'), [0.2, 0.5, 0.8]);
  eq('robust: a first frame after 0 -> t before it is still in the closing blend (u 0.8, frame 0 ease linear)', X.sample('lateStart', 0.1).pose.hip[0], 20);
  check('robust: ... reported as index = last frame', X.sample('lateStart', 0.1).index === 1 && X.sample('lateStart', 0.1).next === 0 && near(X.sample('lateStart', 0.1).u, 0.8));
  {
    const N = X.get('mixed');
    check('robust: a limb that mixes modes has its FK frames converted to IK targets', N.frames.every(f => Array.isArray(f.pose.armNear.to) && Array.isArray(f.pose.armFar.to) && Array.isArray(f.pose.legNear.to) && Array.isArray(f.pose.legFar.to)));
    const wantArm = C.solve({ hip: [0, 94], torso: 90, arm: { a: 20, b: 80 } }).armNear, gotArm = X.sample('mixed', 0.5).joints.armNear;
    check('robust: the converted arm draws where the FK arm was (elbow and hand)', nearPt(gotArm.mid, wantArm.mid, 1e-6) && nearPt(gotArm.end, wantArm.end, 1e-6), js([gotArm.mid, wantArm.mid]));
    const wantLeg = C.solve({ hip: [0, 94], torso: 90, leg: { a: -70, b: -110 } }).legNear, gotLeg = X.sample('mixed', 0).joints.legNear;
    check('robust: the converted leg draws where the FK leg was (knee and ankle)', nearPt(gotLeg.mid, wantLeg.mid, 1e-6) && nearPt(gotLeg.end, wantLeg.end, 1e-6));
    const straight = C.normalise({ frames: [{ at: 0, pose: { hip: [0, 94], torso: 90, arm: { to: [30, 120] }, leg: { a: -90, b: -90 } } }, { at: 0.5, pose: { hip: [0, 94], torso: 90, arm: { a: 0, b: 0 }, leg: { to: [0, 7] } } }] });
    check('robust: a straight FK limb converts with the anatomical bend', straight.frames[1].pose.armNear.bend === -1 && straight.frames[0].pose.legNear.bend === 1 && nearPt(straight.frames[1].pose.armNear.to, [62, 146]));
    check('robust: blend() of an IK pose and an FK pose works too', allFinite(C.blend({ hip: [0, 94], torso: 90, arm: { to: [30, 120] } }, { hip: [0, 94], torso: 90, arm: { a: 0, b: 0 } }, 0.5)));
  }
  {
    const A = { hip: [0, 94], torso: 90, arm: { a: -90, b: -90 }, leg: { to: [0, 7] } }, Bp = { hip: [10, 80], torso: 70, arm: { a: 0, b: 30 }, leg: { to: [20, 7] } };
    const h = C.blend(A, Bp, 0.5);
    check('blend(): public pose blend follows the same rules', nearPt(h.hip, [5, 87]) && near(h.torso, 80) && near(h.armNear.a, -45) && nearPt(h.legNear.to, [10, 7]) && h.legNear.bend === 1);
    check('blend(): k = 0 gives A and k = 1 gives B exactly', same(C.blend(A, Bp, 0), C.blend(A, A, 0.3), 0) && same(C.blend(A, Bp, 1).hip, [10, 80], 0) && C.blend(A, Bp, 1).armNear.b === 30);
  }
  noThrow('robust: lint() on junk input', () => [undefined, null, 5, 'nope', [], {}, { frames: 'x' }, { frames: [null, 3] }, { frames: [{ at: 0, pose: { hip: {}, torso: [], arm: 4, leg: 'x' } }] }, { frames: [{ at: 0, pose: {} }], props: [null], guides: [3], focus: {}, view: 1, still: 'x', duration: 'y' }].forEach(v => C.lint(v)));
  noThrow('robust: sample() / bounds() on junk references return null', () => { if (C.sample(null, 0) !== null || C.sample(5, 0) !== null || C.bounds(undefined) !== null || C.sample([], 0) !== null) throw new Error('expected null'); });
}

// ----------------------------------------------------------------------------------------------- summary
console.log('\n' + (failed ? 'FAILED' : 'PASSED') + ': ' + passed + ' checks ok, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
