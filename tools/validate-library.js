#!/usr/bin/env node
/*
 * tools/validate-library.js - validator for js/library.js (window.CaliLib).
 *
 * Run
 *   node tools/validate-library.js              validate js/library.js
 *   node tools/validate-library.js <file.js>    validate another copy of the library
 *   node tools/validate-library.js --self-test  prove the checks fire: break a fresh copy of
 *                                                                              the library in ~40 ways, expect a failure each time
 *   add --quiet to print only failing checks and the summary line
 *
 * Output: one line per check ("ok   - name" or "FAIL - name", each failure indented underneath), then a summary.
 * Exit code: 0 = everything passed, 1 = at least one check failed, 2 = the library could not be loaded at all.
 *
 * How it works
 *   The library is a classic script. It is run with Node's vm module in an empty context whose only global is
 *   a bare object called "window" (no DOM, no storage), exactly as a test for another module would load it.
 *   validate(lib) then checks the object against the schema written in the header of js/library.js:
 *     - shape and allowed values of every field; lo <= hi in every [min,max] pair; string length limits
 *     - unique ids and slots; every required id present; every reference resolves
 *     - prev/next lines: mutually consistent, acyclic, and equal to the required lines
 *     - each exercise's "paths" equals the paths that really list it
 *     - the 8 paths have exactly the required steps; placement indexes valid and non-decreasing
 *     - the two programmes reproduce the source plan row by row (the plan is transcribed below in PLAN_*,
 *       independently of the library, and parsed with its own small parser)
 *     - the plan's goals and three rules match exactly
 *     - exercise(), path(), programme(), routine() and chain() behave
 *     - no emoji, no angle brackets, no stray whitespace in any string
 *
 * Note on Saturday: the day-by-day plan lists 6 rows for Saturday (it has no cool-down row), so 6 is what is
 * enforced here. The other days have 7, 8, 8, 3, 7 and 0 rows, and the gym session has 11 items.
 *
 * Editing the plan? Change PLAN_HOME / PLAN_GYM / PLAN_ROUTINES here first, then make js/library.js match.
 * No dependencies. Works on Node 18+.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DEFAULT_LIB = path.join(__dirname, '..', 'js', 'library.js');

/* ------------------------------------------------------------------ expected values ---- */

const CATEGORIES = [
  ['skill', 'Skill'], ['push', 'Push'], ['pull', 'Pull'], ['legs', 'Legs'], ['core', 'Core'],
  ['mobility', 'Warm-up & mobility'],
];
const EQUIPMENT = ['bar', 'chairs', 'wall', 'box', 'table', 'parallettes', 'band', 'doorframe', 'rings'];
const MUSCLES = ['shoulders', 'triceps', 'chest', 'lats', 'biceps', 'upper back', 'forearms', 'wrists', 'core',
  'hip flexors', 'lower back', 'glutes', 'quads', 'hamstrings', 'calves'];
const ITEM_BLOCKS = ['warmup', 'skill', 'strength', 'core', 'mobility', 'cooldown'];
const ROUTINE_BLOCKS = ['warmup', 'cooldown', 'mobility'];
const ROUTINE_IDS = ['warmup', 'cooldown', 'mobility'];
const DAY_TYPES = ['skill', 'strength', 'mobility', 'rest'];
const MAX_EXTRA_WORK = 6;

/* Required 'work' exercises: "category unit[*]: ids" (* = perSide). */
const REQUIRED_WORK = `
skill sec: support-hold tuck-l-sit one-leg-l-sit l-sit v-sit box-pike-hold wall-handstand-hold freestanding-handstand planche-lean frog-stand tuck-planche advanced-tuck-planche straddle-planche full-planche tuck-front-lever advanced-tuck-front-lever one-leg-front-lever straddle-front-lever front-lever tuck-back-lever advanced-tuck-back-lever straddle-back-lever back-lever
skill reps: wall-walk skin-the-cat muscle-up-negative muscle-up
push reps: push-up diamond-push-up feet-elevated-push-up pseudo-planche-push-up pike-push-up elevated-pike-push-up wall-hspu-negative wall-hspu dip straight-bar-dip
pull sec: dead-hang
pull reps: scapular-pull-up negative-pull-up pull-up chin-up chest-to-bar-pull-up table-row
legs reps*: bulgarian-split-squat single-leg-glute-bridge assisted-pistol-squat box-pistol-squat pistol-squat
core sec: hollow-body-hold arch-body-hold
core reps: hollow-body-rock hanging-knee-raise lying-leg-raise
`.trim().split('\n').map(line => {
  const m = line.match(/^(\w+) (reps|sec)(\*?): (.+)$/);
  return { category: m[1], unit: m[2], perSide: m[3] === '*', ids: m[4].split(' ') };
});

const REQUIRED_DRILLS = ['wrist-circles', 'wrist-rocks', 'palm-lifts', 'arm-circles', 'scapular-push-up',
  'downward-dog', 'wrist-stretch', 'doorway-chest-stretch', 'childs-pose', 'deep-squat-hold', 'pigeon-stretch',
  'thread-the-needle', 'easy-walk'];

/* Required prev/next lines, easiest first. The three pistol variations must form one line in some order. */
const REQUIRED_LINES = [
  ['support-hold', 'tuck-l-sit', 'one-leg-l-sit', 'l-sit', 'v-sit'],
  ['pike-push-up', 'elevated-pike-push-up', 'wall-hspu-negative', 'wall-hspu'],
  ['box-pike-hold', 'wall-walk', 'wall-handstand-hold', 'freestanding-handstand'],
  ['frog-stand', 'tuck-planche', 'advanced-tuck-planche', 'straddle-planche', 'full-planche'],
  ['negative-pull-up', 'pull-up', 'chest-to-bar-pull-up'],
  ['muscle-up-negative', 'muscle-up'],
  ['tuck-front-lever', 'advanced-tuck-front-lever', 'one-leg-front-lever', 'straddle-front-lever', 'front-lever'],
  ['skin-the-cat', 'tuck-back-lever', 'advanced-tuck-back-lever', 'straddle-back-lever', 'back-lever'],
];
const PISTOL_IDS = ['assisted-pistol-squat', 'box-pistol-squat', 'pistol-squat'];
/* Foundation exercises that are trained alongside later steps: they must stay out of every line. */
const NEVER_IN_A_LINE = ['planche-lean', 'pseudo-planche-push-up', 'dead-hang', 'scapular-pull-up'];

/* The 8 paths: id, name, steps. "pistol" steps are the pistol line in whatever order the library chose. */
const REQUIRED_PATHS = [
  ['hspu', 'Handstand push-up', ['pike-push-up', 'elevated-pike-push-up', 'wall-hspu-negative', 'wall-hspu']],
  ['planche', 'Planche', ['frog-stand', 'tuck-planche', 'advanced-tuck-planche', 'straddle-planche', 'full-planche']],
  ['lsit', 'L-sit', ['support-hold', 'tuck-l-sit', 'one-leg-l-sit', 'l-sit', 'v-sit']],
  ['handstand', 'Handstand', ['box-pike-hold', 'wall-walk', 'wall-handstand-hold', 'freestanding-handstand']],
  ['muscle-up', 'Muscle-up', ['pull-up', 'chest-to-bar-pull-up', 'straight-bar-dip', 'muscle-up-negative', 'muscle-up']],
  ['front-lever', 'Front lever', ['tuck-front-lever', 'advanced-tuck-front-lever', 'one-leg-front-lever', 'straddle-front-lever', 'front-lever']],
  ['back-lever', 'Back lever', ['skin-the-cat', 'tuck-back-lever', 'advanced-tuck-back-lever', 'straddle-back-lever', 'back-lever']],
  ['pistol', 'Pistol squat', null],
];
const REQUIRED_SUPPORT = { planche: ['planche-lean', 'pseudo-planche-push-up'], pistol: ['bulgarian-split-squat'] };

/* The plan's goals: id -> [value, goalPhase]. Every other work exercise must have goalPhase null. */
const GOALS = {
  'box-pike-hold': [30, 'Weeks 1–4'], 'pike-push-up': [15, 'Weeks 1–4'], 'planche-lean': [20, 'Weeks 1–4'],
  'support-hold': [30, 'Weeks 1–4'],
  'pseudo-planche-push-up': [8, 'Weeks 1–8'], 'hollow-body-hold': [30, 'Weeks 1–8'], 'pull-up': [10, 'Weeks 1–8'],
  'tuck-l-sit': [20, 'Weeks 1–8'], 'dip': [15, 'Weeks 1–8'], 'bulgarian-split-squat': [12, 'Weeks 1–8'],
  'elevated-pike-push-up': [10, 'Weeks 5–8'], 'frog-stand': [20, 'Weeks 5–8'],
  'pistol-squat': [5, 'Weeks 5–12+'],
  'tuck-planche': [10, 'Weeks 9–12+'], 'wall-hspu-negative': [4, 'Weeks 9–12+'], 'wall-hspu': [1, 'Weeks 9–12+'],
  'l-sit': [10, 'Weeks 9–12+'],
  'wall-handstand-hold': [60, 'Later, once box pike is easy'],
};

const RULES = {
  howOften: '2–3× a week with a rest day between. Pair with leg days or rest days, not the day before or after heavy bench, overhead press or rows.',
  goldenRule: 'Stop a set when your form breaks. Sharp wrist or elbow pain, or pain still there the next day = cut back.',
  moveUpWhen: 'Every set hits the top of the range with good form → go to the next variation (see the Progress tab).',
};

const GLOSSARY_TERMS = ['rir', 'set', 'rep', 'hold', 'tempo', 'hollow body', 'arch body', 'shoulder blades',
  'protraction', 'depression', 'retraction', 'pike', 'tuck', 'straddle', 'negative', 'lockout', 'false grip',
  'kipping', 'deload'];

/*
 * The source plan, transcribed row by row.
 *   routine row:  ['@routineId', block, minutes, note]
 *   exercise row: [exerciseId, block, 'Sets', 'Reps / time', 'Rest', 'How to do it', { alt, light, optional, rir }]
 * "rir" is given only where the row states it (light / not to failure / stop 2-3 short -> [2,3]; keep 2 in the
 * tank -> [2,2]); everywhere else the item must carry the exercise's default dosage.rir (null for a drill).
 */
const PLAN_HOME = [
  { id: 'home-mon', dow: 1, title: 'Skill A: L-sit + getting used to upside down', type: 'skill', minutes: 50, rows: [
    ['@warmup', 'warmup', 10, 'The wrist and shoulder routine. Never skip it.'],
    ['support-hold', 'skill', '3', '20–30s', '60s', 'Arms locked, shoulders pushed down away from your ears. The first step of the L-sit.'],
    ['tuck-l-sit', 'skill', '5', '10–20s', '60–90s', 'Main skill of the day. Knees tucked to your chest, feet off the floor, push down hard. When 20s is easy, straighten one leg, then both.'],
    ['box-pike-hold', 'skill', '4', '20–30s', '60s', 'Feet on a chair, hands on the floor, hips stacked over your shoulders. Gets you used to being upside down without a full handstand.'],
    ['elevated-pike-push-up', 'strength', '3', '5–6', '2 min', 'Stop 2–3 reps before failure. From week 9, swap for wall HSPU negatives.', { light: true, rir: [2, 3] }],
    ['hollow-body-hold', 'core', '3', '20–30s', '45s', 'Lower back pressed into the floor.'],
    ['@cooldown', 'cooldown', 5, "Wrists, chest, child's pose."],
  ] },
  { id: 'home-tue', dow: 2, title: 'Strength: pull + legs', type: 'strength', minutes: 60, rows: [
    ['@warmup', 'warmup', 10, 'Same routine. Add a few dead hangs if you have a bar.'],
    ['pull-up', 'strength', '4', '6–10', '2 min', 'No bar? Lie under a sturdy table, grip the edge, pull your chest up to it.', { alt: 'table-row' }],
    ['chin-up', 'strength', '3', '6–10', '2 min', 'Palms facing you. Full hang at the bottom, chin over the bar.', { alt: 'table-row' }],
    ['scapular-pull-up', 'strength', '3', '8', '60s', 'Arms straight, pull your shoulder blades down and back. Great for shoulder health.'],
    ['bulgarian-split-squat', 'strength', '3', '8–12 each', '90s', 'Back foot on a chair or bed. Slow on the way down.'],
    ['single-leg-glute-bridge', 'strength', '3', '12 each', '60s', 'Squeeze your glute hard at the top for 1 second.'],
    ['hanging-knee-raise', 'core', '3', '10–12', '60s', 'No swinging. Curl your hips up, not just your knees.', { alt: 'lying-leg-raise' }],
    ['@cooldown', 'cooldown', 5, 'Lats, hips, hamstrings.'],
  ] },
  { id: 'home-wed', dow: 3, title: 'Strength: push + core', type: 'strength', minutes: 60, rows: [
    ['@warmup', 'warmup', 10, 'Same routine, extra time on wrists.'],
    ['pike-push-up', 'strength', '4', '6–10', '2 min', 'Your main lift for handstand push-ups. Head lowers in FRONT of your hands. 3s down.', { alt: 'elevated-pike-push-up' }],
    ['dip', 'strength', '3', '8–12', '2 min', 'Lean slightly forward. Stop the depth where your shoulders still feel good.'],
    ['pseudo-planche-push-up', 'strength', '3', '6–8', '2 min', 'Hands by your lower ribs, keep the forward lean the whole rep.'],
    ['diamond-push-up', 'strength', '3', '10–15', '90s', 'Hands together under your chest. Elbows close to your body.'],
    ['arch-body-hold', 'core', '3', '20s', '45s', 'Superman position. Squeeze glutes and upper back.'],
    ['tuck-l-sit', 'core', '3', '10s', '60s', 'On the floor, chairs or parallettes. Arms locked, push down hard.'],
    ['@cooldown', 'cooldown', 5, 'Chest, front of shoulders, wrists.'],
  ] },
  { id: 'home-thu', dow: 4, title: 'Rest + mobility', type: 'mobility', minutes: 30, rows: [
    ['@warmup', 'mobility', 10, 'The full warm-up wrist series, done slowly and gently.'],
    ['@mobility', 'mobility', 12, 'Downward dog, deep squat hold, pigeon stretch, thread the needle.'],
    ['easy-walk', 'mobility', '1', '20–30 min', '–', 'Just move. No hard training today.'],
  ] },
  { id: 'home-fri', dow: 5, title: 'Skill B: planche + L-sit', type: 'skill', minutes: 50, rows: [
    ['@warmup', 'warmup', 10, 'Same routine. Extra wrist rocks before planche work.'],
    ['tuck-l-sit', 'skill', '4', '10–20s', '60–90s', 'Shorter than in Skill A. Quality only.'],
    ['planche-lean', 'skill', '4', '10–20s', '60–90s', 'Main skill of the day. Arms locked, lean a little further each week.'],
    ['frog-stand', 'skill', '4', '5–15s', '90s', 'Frog stand until 20s is easy, then try tuck planche (knees off the elbows).'],
    ['pseudo-planche-push-up', 'strength', '2', '5–6', '2 min', 'Smooth reps, not to failure.', { light: true, rir: [2, 3] }],
    ['hollow-body-rock', 'core', '3', '15', '45s', 'Hold the hollow shape and rock gently.'],
    ['@cooldown', 'cooldown', 5, 'Wrists and forearms especially.'],
  ] },
  { id: 'home-sat', dow: 6, title: 'Strength: full body', type: 'strength', minutes: 50, rows: [
    ['@warmup', 'warmup', 10, 'Same routine.'],
    ['pull-up', 'strength', '3', '6–10', '2 min', 'Try for 1 more rep than on your pull + legs day.', { alt: 'table-row' }],
    ['feet-elevated-push-up', 'strength', '3', '10–15', '90s', 'Feet on a chair. Body in one straight line.'],
    ['pike-push-up', 'strength', '3', '8–10', '2 min', "You've already pressed this week, so keep 2 reps in the tank.", { rir: [2, 2] }],
    ['@pistol', 'strength', '3', '6–10 each', '90s', 'Hold a door frame for balance, or sit down to a chair on one leg.'],
    ['hollow-body-hold', 'core', '3', '30s', '45s', 'Finish strong.'],
  ] },
  { id: 'home-sun', dow: 0, title: 'Full rest', type: 'rest', minutes: null, note: 'Eat well, sleep well. A light walk is fine.', rows: [] },
];
const HOME_KIT = 'A doorway pull-up bar if you can get one (no bar = rows under a sturdy table), two sturdy chairs for dips, a wall, and a chair or box.';

/* Gym week: warm-up routine, the Skill / Strength / Core rows of the source plan, cool-down routine (11 items). */
const PLAN_GYM = [
  ['@warmup', 'warmup', 10, null],
  ['tuck-l-sit', 'skill', '4–5', '10–20s', '60–90s', 'On the floor, chairs or parallettes. Knees tucked, feet off the floor, arms locked, push down hard. When 20s is easy, straighten one leg, then both.'],
  ['planche-lean', 'skill', '4', '10–20s', '60–90s', 'Push-up position, arms locked. Lean shoulders past your hands, shoulder blades pushed apart. Lean a bit further each week.'],
  ['frog-stand', 'skill', '3', '10–20s', '60s', 'Knees on the backs of your elbows, tip forward until your feet lift.', { optional: true }],
  ['pike-push-up', 'strength', '3–4', '6–10', '2 min', 'Hips high. Head lowers in FRONT of your hands (a triangle). Elbows about 45°. 3s down, 1s up. Feet on a box once 4×10 is easy.'],
  ['pseudo-planche-push-up', 'strength', '3', '6–8', '2 min', 'Hands turned out, by your lower ribs. Keep the forward lean the whole rep. Use your knees if needed.'],
  ['pull-up', 'strength', '3', '6–10', '2 min', 'Balances all the pushing and keeps your shoulders healthy.', { alt: 'table-row' }],
  ['hollow-body-hold', 'core', '3', '20–30s', '45s', 'Lower back pressed into the floor.'],
  ['arch-body-hold', 'core', '3', '20s', '45s', 'Squeeze your glutes and upper back.'],
  ['box-pike-hold', 'core', '3', '20–30s', '60s', 'Feet on a chair, hands on the floor, hips over your shoulders. Gentle practice for being upside down.', { optional: true }],
  ['@cooldown', 'cooldown', 5, null],
];

/* Routines: [exerciseId, sets, dose, note]. warmup and cooldown come from the source plan; mobility is free text. */
const PLAN_ROUTINES = {
  warmup: [
    ['wrist-circles', 1, '20 each way', 'Slow, full circles.'],
    ['wrist-rocks', 1, '10 each position', 'Fingers forward, then sideways, then pointing back at your knees.'],
    ['palm-lifts', 1, '10', 'Hands flat, lift your palms and keep your fingers on the floor.'],
    ['arm-circles', 1, '15 each', 'Loosen up the shoulders.'],
    ['scapular-push-up', 2, '10', 'Arms stay straight. Only your shoulder blades move together and apart.'],
    ['downward-dog', 1, '30s', 'Push your chest toward your feet.'],
    ['hollow-body-hold', 1, '20s', 'Just to switch your core on.'],
  ],
  cooldown: [
    ['wrist-stretch', 1, '30s each', 'Palms down and palms up, both directions.'],
    ['doorway-chest-stretch', 1, '30s', 'Forearm on the door frame, step through.'],
    ['childs-pose', 1, '30s', 'Arms reaching forward.'],
  ],
  mobility: ['downward-dog', 'deep-squat-hold', 'pigeon-stretch', 'thread-the-needle'],
};
const ROUTINE_MINUTES = { warmup: 10, cooldown: 5 };

/* Plan text -> values (an independent implementation of the conversion rules). */
function parseSets(text) {
  const m = String(text).match(/^(\d+)(?:–(\d+))?$/);
  return m ? [Number(m[1]), Number(m[2] || m[1])] : null;
}
function parseAmount(text) {
  const m = String(text).match(/^(\d+)(?:–(\d+))?(s| min)?( each)?$/);
  if (!m) return null;
  return {
    range: [Number(m[1]), Number(m[2] || m[1])],
    unit: m[3] === 's' ? 'sec' : m[3] === ' min' ? 'min' : 'reps',
    perSide: Boolean(m[4]),
  };
}
function parseRest(text) {
  if (text === '–') return { rest: null, restSec: null };
  const m = String(text).match(/^(\d+)(?:–(\d+))?(s| min)$/);
  if (!m) return null;
  const k = m[3] === 's' ? 1 : 60;
  const lo = Number(m[1]) * k;
  const hi = Number(m[2] || m[1]) * k;
  return { rest: text, restSec: (lo + hi) / 2 };
}

/* ------------------------------------------------------------------ loading ---- */

/* Runs the library in an empty vm context. Returns { lib, windowKeys, globalKeys, code }. */
function loadLibrary(file) {
  const code = fs.readFileSync(file, 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox, { filename: file });
  return { lib: sandbox.window.CaliLib, windowKeys: Object.keys(sandbox.window), globalKeys: Object.keys(sandbox), code, file };
}

/* ------------------------------------------------------------------ small helpers ---- */

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string' && v.length > 0;
const isInt = v => Number.isInteger(v);
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = v => (v === undefined ? 'undefined' : JSON.stringify(v));

/* [min,max] with numbers, min <= max, both inside [lo,hi]. Returns an error text or ''. */
function pairError(v, lo, hi, intOnly) {
  if (!Array.isArray(v) || v.length !== 2) return 'must be a [min,max] pair, got ' + show(v);
  if (!v.every(intOnly ? isInt : isNum)) return 'must hold two ' + (intOnly ? 'whole numbers' : 'numbers') + ', got ' + show(v);
  if (v[0] > v[1]) return 'min is greater than max in ' + show(v);
  if (v[0] < lo || v[1] > hi) return 'is outside ' + lo + '..' + hi + ': ' + show(v);
  return '';
}

/* Rough sentence count: sentence-ending punctuation followed by a space or the end of the string. */
function sentences(text) {
  return (String(text).match(/[.!?](?=["')\]]*(\s|$))/g) || []).length;
}

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/u;

/* Every string anywhere in the library, with a readable location. Functions are skipped. */
function allStrings(value, where, out) {
  if (typeof value === 'string') out.push([where, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => allStrings(v, where + '[' + i + ']', out));
  else if (isObj(value)) Object.keys(value).forEach(k => allStrings(value[k], where ? where + '.' + k : k, out));
  return out;
}

function checkKeys(fail, obj, where, required, optional) {
  if (!isObj(obj)) { fail(where + ' must be an object, got ' + show(obj)); return false; }
  required.forEach(k => { if (!(k in obj)) fail(where + ' is missing "' + k + '"'); });
  Object.keys(obj).forEach(k => {
    if (!required.includes(k) && !(optional || []).includes(k)) fail(where + ' has an unknown field "' + k + '"');
  });
  return true;
}

function strList(fail, v, where, min, max, maxLen) {
  if (!Array.isArray(v)) { fail(where + ' must be an array of strings, got ' + show(v)); return; }
  if (v.length < min || v.length > max) fail(where + ' must have ' + min + ' to ' + max + ' entries, has ' + v.length);
  v.forEach((s, i) => {
    if (!isStr(s)) fail(where + '[' + i + '] must be a non-empty string');
    else if (maxLen && s.length > maxLen) fail(where + '[' + i + '] is ' + s.length + ' characters (limit ' + maxLen + '): ' + s);
  });
}

function dosageErrors(fail, d, where, withPerWeek) {
  const keys = ['sets', 'range', 'restSec', 'rir'].concat(withPerWeek ? ['perWeek'] : []);
  if (!checkKeys(fail, d, where, keys)) return;
  const e = [
    ['sets', pairError(d.sets, 1, 12, true)],
    ['range', pairError(d.range, 1, 3600, false)],
    ['restSec', pairError(d.restSec, 0, 600, false)],
    ['rir', pairError(d.rir, 0, 5, true)],
  ];
  if (withPerWeek) e.push(['perWeek', pairError(d.perWeek, 1, 7, true)]);
  e.forEach(([k, msg]) => { if (msg) fail(where + '.' + k + ' ' + msg); });
}

/* ------------------------------------------------------------------ the checks ---- */

/*
 * validate(loaded) -> [ { name, failures: [string] } ]   one entry per check, in a fixed order.
 * Never throws on bad data: a check that cannot run reports why.
 */
function validate(loaded) {
  const results = [];
  const lib = loaded.lib;
  function check(name, fn) {
    const failures = [];
    try { fn(msg => failures.push(msg)); }
    catch (err) { failures.push('the check itself crashed (earlier failures usually explain why): ' + (err && err.stack ? err.stack.split('\n').slice(0, 2).join(' ') : err)); }
    results.push({ name, failures });
  }

  check('library loads and attaches exactly one global', fail => {
    if (!same(loaded.windowKeys, ['CaliLib'])) fail('window should gain exactly ["CaliLib"], got ' + show(loaded.windowKeys));
    if (!same(loaded.globalKeys, ['window'])) fail('the script leaked globals: ' + show(loaded.globalKeys.filter(k => k !== 'window')));
    if (!isObj(lib)) { fail('window.CaliLib is not an object'); return; }
    const body = loaded.code.replace(/^\uFEFF?(\s*\/\*[\s\S]*?\*\/|\s*\/\/[^\n]*\n)*\s*/, '');
    if (!/^\(function\s*\([^)]*\)\s*\{\s*'use strict';/.test(body)) fail("the file must be one IIFE that starts with 'use strict'");
    if (/^\s*(import|export)\s/m.test(loaded.code)) fail('the file must be a classic script (no import / export)');
    const bare = {};
    vm.runInNewContext(loaded.code, bare, { filename: loaded.file });
    if (!isObj(bare.CaliLib) && !(isObj(bare.window) && isObj(bare.window.CaliLib))) fail('with no window object at all the library should attach to the global object');
  });
  if (!isObj(lib)) return results;

  const exercises = Array.isArray(lib.EXERCISES) ? lib.EXERCISES : [];
  const paths = Array.isArray(lib.PATHS) ? lib.PATHS : [];
  const programmes = Array.isArray(lib.PROGRAMMES) ? lib.PROGRAMMES : [];
  const routines = isObj(lib.ROUTINES) ? lib.ROUTINES : {};
  const byId = new Map(exercises.filter(isObj).map(e => [e.id, e]));
  const pathById = new Map(paths.filter(isObj).map(p => [p.id, p]));
  const has = id => byId.has(id);
  /* The pistol line as the library ordered it (needed by the path and programme checks). */
  const pistolLine = (() => {
    const start = PISTOL_IDS.find(id => byId.get(id) && byId.get(id).prev === null);
    const line = [];
    for (let id = start; id && PISTOL_IDS.includes(id) && !line.includes(id); id = byId.get(id) && byId.get(id).next) line.push(id);
    return line;
  })();

  check('top level: version, field names, categories', fail => {
    checkKeys(fail, lib, 'CaliLib', ['VERSION', 'CATEGORIES', 'EXERCISES', 'PATHS', 'PROGRAMMES', 'ROUTINES', 'GLOSSARY',
      'RULES', 'exercise', 'path', 'programme', 'routine', 'chain']);
    if (lib.VERSION !== 1) fail('VERSION must be 1, got ' + show(lib.VERSION));
    ['EXERCISES', 'PATHS', 'PROGRAMMES', 'GLOSSARY', 'CATEGORIES'].forEach(k => { if (!Array.isArray(lib[k])) fail(k + ' must be an array'); });
    ['exercise', 'path', 'programme', 'routine', 'chain'].forEach(k => { if (typeof lib[k] !== 'function') fail(k + ' must be a function'); });
    const want = CATEGORIES.map(([id, label]) => ({ id, label }));
    if (!same(lib.CATEGORIES, want)) fail('CATEGORIES must be exactly ' + show(want) + ', got ' + show(lib.CATEGORIES));
  });

  check('exercises: unique kebab-case ids', fail => {
    const seen = new Set();
    exercises.forEach((e, i) => {
      if (!isObj(e) || !isStr(e.id)) { fail('EXERCISES[' + i + '] has no id'); return; }
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(e.id)) fail('id is not kebab-case: ' + e.id);
      if (seen.has(e.id)) fail('duplicate exercise id: ' + e.id);
      seen.add(e.id);
    });
  });

  check('exercises: every required id present, right category / kind / unit / perSide, at most ' + MAX_EXTRA_WORK + ' extra', fail => {
    const required = new Set(REQUIRED_DRILLS);
    REQUIRED_WORK.forEach(group => group.ids.forEach(id => {
      required.add(id);
      const e = byId.get(id);
      if (!e) { fail('missing required exercise: ' + id); return; }
      if (e.kind !== 'work') fail(id + ' must be kind "work"');
      if (e.category !== group.category) fail(id + ' must be in category ' + group.category + ', got ' + show(e.category));
      if (e.unit !== group.unit) fail(id + ' must be measured in ' + group.unit + ', got ' + show(e.unit));
      if (e.perSide !== group.perSide) fail(id + ' perSide must be ' + group.perSide);
    }));
    REQUIRED_DRILLS.forEach(id => {
      const e = byId.get(id);
      if (!e) { fail('missing required drill: ' + id); return; }
      if (e.kind !== 'drill') fail(id + ' must be kind "drill"');
      if (e.category !== 'mobility') fail(id + ' must be in category mobility');
    });
    const extra = exercises.filter(e => isObj(e) && !required.has(e.id));
    extra.forEach(e => { if (e.kind !== 'work') fail('extra exercise ' + e.id + ' must be kind "work" (only work exercises may be added)'); });
    if (extra.length > MAX_EXTRA_WORK) fail('at most ' + MAX_EXTRA_WORK + ' extra exercises allowed, found ' + extra.length + ': ' + extra.map(e => e.id).join(', '));
    if (byId.get('dip') && byId.get('dip').name !== 'Dips') fail('dip must be named "Dips"');
  });

  check('exercises: shape and allowed values of every field', fail => {
    const fields = ['id', 'name', 'category', 'kind', 'unit', 'perSide', 'level', 'equipment', 'muscles', 'summary', 'setup',
      'cues', 'mistakes', 'practice', 'dosage', 'goal', 'goalPhase', 'prev', 'next', 'nextWhen', 'paths', 'alt', 'safety'];
    const catIds = CATEGORIES.map(c => c[0]);
    exercises.forEach((e, i) => {
      const w = isObj(e) && isStr(e.id) ? e.id : 'EXERCISES[' + i + ']';
      if (!checkKeys(fail, e, w, fields)) return;
      if (!isStr(e.name)) fail(w + '.name must be a non-empty string');
      if (!catIds.includes(e.category)) fail(w + '.category is not a known category: ' + show(e.category));
      if (e.kind !== 'work' && e.kind !== 'drill') fail(w + '.kind must be "work" or "drill"');
      if (e.kind === 'drill' && e.category !== 'mobility') fail(w + ' is a drill, so its category must be mobility');
      if (e.kind === 'work' && e.category === 'mobility') fail(w + ' is in mobility, so its kind must be drill');
      if (e.unit !== 'reps' && e.unit !== 'sec') fail(w + '.unit must be "reps" or "sec"');
      if (typeof e.perSide !== 'boolean') fail(w + '.perSide must be true or false');
      if (!isInt(e.level) || e.level < 1 || e.level > 5) fail(w + '.level must be a whole number 1..5');
      if (!Array.isArray(e.equipment) || e.equipment.some(x => !EQUIPMENT.includes(x)) || new Set(e.equipment).size !== e.equipment.length) {
        fail(w + '.equipment must be a list of distinct values from ' + EQUIPMENT.join('|') + ', got ' + show(e.equipment));
      }
      if (!Array.isArray(e.muscles) || e.muscles.length < 2 || e.muscles.length > 4 || e.muscles.some(x => !MUSCLES.includes(x)) ||
          new Set(e.muscles).size !== e.muscles.length) {
        fail(w + '.muscles must be 2 to 4 distinct names from the muscle list, got ' + show(e.muscles));
      }
      if (!isStr(e.summary)) fail(w + '.summary must be a non-empty string');
      else if (sentences(e.summary) !== 1 || !/[.]$/.test(e.summary)) fail(w + '.summary must be ONE sentence: ' + e.summary);
      strList(fail, e.setup, w + '.setup', 1, 3);
      strList(fail, e.cues, w + '.cues', 3, 5, 110);
      strList(fail, e.mistakes, w + '.mistakes', 2, 4, 130);
      (Array.isArray(e.mistakes) ? e.mistakes : []).forEach((m, k) => {
        const parts = String(m).split(' - ');
        if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) fail(w + '.mistakes[' + k + '] must read "Mistake - fix" with exactly one spaced hyphen: ' + m);
      });
      if (!isStr(e.practice)) fail(w + '.practice must be a non-empty string');
      else if (sentences(e.practice) < 1 || sentences(e.practice) > 3) fail(w + '.practice must be 1 to 3 sentences (found ' + sentences(e.practice) + ')');
      dosageErrors(fail, e.dosage, w + '.dosage', true);
      if (e.kind === 'work' && !(isNum(e.goal) && e.goal > 0)) fail(w + '.goal must be a positive number for a work exercise');
      if (e.kind === 'drill' && e.goal !== null) fail(w + '.goal must be null for a drill');
      if (e.goalPhase !== null && !isStr(e.goalPhase)) fail(w + '.goalPhase must be a string or null');
      ['prev', 'next'].forEach(k => { if (e[k] !== null && !isStr(e[k])) fail(w + '.' + k + ' must be an id or null'); });
      if (e.next !== null && !isStr(e.nextWhen)) fail(w + ' has a next step, so nextWhen must say when to move up');
      if (e.next === null && e.nextWhen !== null) fail(w + ' has no next step, so nextWhen must be null');
      if (!Array.isArray(e.paths) || e.paths.some(x => !isStr(x))) fail(w + '.paths must be an array of path ids');
      if (!Array.isArray(e.alt) || e.alt.some(x => !isStr(x)) || new Set(e.alt).size !== e.alt.length) fail(w + '.alt must be an array of distinct ids');
      else if (e.alt.includes(e.id)) fail(w + '.alt must not list the exercise itself');
      if (e.safety !== null && !isStr(e.safety)) fail(w + '.safety must be a string or null');
      else if (e.safety !== null && sentences(e.safety) !== 1) fail(w + '.safety must be one sentence: ' + e.safety);
    });
  });

  check('exercises: references resolve (prev, next, alt, paths)', fail => {
    exercises.filter(isObj).forEach(e => {
      ['prev', 'next'].forEach(k => { if (e[k] !== null && !has(e[k])) fail(e.id + '.' + k + ' points at an unknown exercise: ' + show(e[k])); });
      (Array.isArray(e.alt) ? e.alt : []).forEach(a => {
        if (!has(a)) fail(e.id + '.alt lists an unknown exercise: ' + a);
        else if (byId.get(a).unit !== e.unit) fail(e.id + '.alt ' + a + ' is measured in a different unit, so it cannot be a drop-in substitute');
      });
      (Array.isArray(e.paths) ? e.paths : []).forEach(p => { if (!pathById.has(p)) fail(e.id + '.paths lists an unknown path: ' + p); });
    });
  });

  check('prev / next: mutually consistent, acyclic, harder never lower in level', fail => {
    exercises.filter(isObj).forEach(e => {
      if (e.prev !== null && e.prev === e.next) fail(e.id + ' has the same prev and next');
      if (e.prev === e.id || e.next === e.id) fail(e.id + ' points at itself');
      const n = byId.get(e.next);
      const p = byId.get(e.prev);
      if (n && n.prev !== e.id) fail(e.id + '.next is ' + e.next + ' but ' + e.next + '.prev is ' + show(n.prev));
      if (p && p.next !== e.id) fail(e.id + '.prev is ' + e.prev + ' but ' + e.prev + '.next is ' + show(p.next));
      if (n && n.level < e.level) fail(e.next + ' (level ' + n.level + ') is the harder step after ' + e.id + ' (level ' + e.level + ')');
      if (n && n.perSide !== e.perSide) fail(e.id + ' and its next step ' + e.next + ' differ in perSide');
      const seen = new Set([e.id]);
      for (let cur = n; cur; cur = byId.get(cur.next)) {
        if (seen.has(cur.id)) { fail('cycle in the next chain starting at ' + e.id); break; }
        seen.add(cur.id);
      }
    });
    const nextTargets = exercises.filter(e => isObj(e) && e.next !== null).map(e => e.next);
    nextTargets.filter((id, i) => nextTargets.indexOf(id) !== i).forEach(id => fail('more than one exercise has next = ' + id));
  });

  check('prev / next: the required lines exist exactly; foundation exercises stay out of lines', fail => {
    const lineOf = id => {
      let cur = byId.get(id);
      const guard = new Set();
      while (cur && cur.prev !== null && byId.get(cur.prev) && !guard.has(cur.id)) { guard.add(cur.id); cur = byId.get(cur.prev); }
      const line = [];
      while (cur && !line.includes(cur.id)) { line.push(cur.id); cur = byId.get(cur.next); }
      return line;
    };
    REQUIRED_LINES.forEach(line => line.forEach(id => {
      if (!same(lineOf(id), line)) fail('line through ' + id + ' should be ' + line.join(' > ') + ', got ' + lineOf(id).join(' > '));
    }));
    if (!same(lineOf(PISTOL_IDS[0]).slice().sort(), PISTOL_IDS.slice().sort())) fail('the three pistol variations must form one line, got ' + lineOf(PISTOL_IDS[0]).join(' > '));
    else if (lineOf(PISTOL_IDS[0])[2] !== 'pistol-squat') fail('pistol-squat must be the last step of the pistol line');
    NEVER_IN_A_LINE.forEach(id => {
      const e = byId.get(id);
      if (e && (e.prev !== null || e.next !== null)) fail(id + ' is a foundation exercise and must stay out of prev/next lines');
    });
  });

  check('goals: the plan\'s goals match exactly; every other work exercise has a goal and no phase', fail => {
    Object.keys(GOALS).forEach(id => {
      const e = byId.get(id);
      if (!e) { fail('goal exercise missing: ' + id); return; }
      if (e.goal !== GOALS[id][0]) fail(id + '.goal must be ' + GOALS[id][0] + ', got ' + show(e.goal));
      if (e.goalPhase !== GOALS[id][1]) fail(id + '.goalPhase must be ' + show(GOALS[id][1]) + ', got ' + show(e.goalPhase));
    });
    exercises.filter(isObj).forEach(e => {
      if (!(e.id in GOALS) && e.goalPhase !== null) fail(e.id + '.goalPhase must be null (it is not one of the plan\'s own goals)');
      if (e.kind === 'work' && isNum(e.goal) && Array.isArray(e.dosage && e.dosage.range) && e.goal < e.dosage.range[0]) {
        fail(e.id + '.goal (' + e.goal + ') is below the bottom of its own working range ' + show(e.dosage.range));
      }
    });
  });

  check('paths: exactly the 8 required paths, unique ids, required steps in order', fail => {
    const ids = paths.map(p => isObj(p) && p.id);
    if (!same(ids, REQUIRED_PATHS.map(r => r[0]))) fail('PATHS ids must be ' + REQUIRED_PATHS.map(r => r[0]).join(', ') + ' in that order, got ' + ids.join(', '));
    if (new Set(ids).size !== ids.length) fail('duplicate path id');
    REQUIRED_PATHS.forEach(([id, name, steps]) => {
      const p = pathById.get(id);
      if (!p) return;
      if (p.name !== name) fail(id + '.name must be ' + show(name) + ', got ' + show(p.name));
      const got = (Array.isArray(p.steps) ? p.steps : []).map(s => isObj(s) && s.exerciseId);
      const want = steps || pistolLine;
      if (!same(got, want)) fail(id + ' steps must be ' + want.join(' > ') + ', got ' + got.join(' > '));
      (REQUIRED_SUPPORT[id] || []).forEach(s => { if (!(Array.isArray(p.support) && p.support.includes(s))) fail(id + '.support must include ' + s); });
    });
  });

  check('paths: shape of every field, references, placement', fail => {
    const fields = ['id', 'name', 'tagline', 'summary', 'timeline', 'equipment', 'prerequisites', 'howToTrain', 'frequency',
      'steps', 'support', 'placement', 'safety'];
    paths.forEach((p, i) => {
      const w = 'path ' + (isObj(p) && isStr(p.id) ? p.id : '#' + i);
      if (!checkKeys(fail, p, w, fields)) return;
      ['id', 'name', 'tagline', 'summary', 'timeline'].forEach(k => { if (!isStr(p[k])) fail(w + '.' + k + ' must be a non-empty string'); });
      if (isStr(p.tagline) && p.tagline.length > 60) fail(w + '.tagline is ' + p.tagline.length + ' characters (limit 60)');
      if (isStr(p.summary) && (sentences(p.summary) < 2 || sentences(p.summary) > 3)) fail(w + '.summary must be 2 or 3 sentences (found ' + sentences(p.summary) + ')');
      if (!Array.isArray(p.equipment) || p.equipment.some(x => !EQUIPMENT.includes(x)) || new Set(p.equipment).size !== p.equipment.length) {
        fail(w + '.equipment must be a list of distinct values from ' + EQUIPMENT.join('|'));
      }
      if (!Array.isArray(p.prerequisites) || p.prerequisites.length < 1) fail(w + '.prerequisites must have at least one entry');
      else p.prerequisites.forEach((q, k) => {
        if (!checkKeys(fail, q, w + '.prerequisites[' + k + ']', ['text', 'exerciseId'])) return;
        if (!isStr(q.text)) fail(w + '.prerequisites[' + k + '].text must be a non-empty string');
        if (q.exerciseId !== null && !has(q.exerciseId)) fail(w + '.prerequisites[' + k + '].exerciseId is unknown: ' + show(q.exerciseId));
      });
      strList(fail, p.howToTrain, w + '.howToTrain', 3, 5);
      if (checkKeys(fail, p.frequency, w + '.frequency', ['perWeek', 'restDays'])) {
        const e = pairError(p.frequency.perWeek, 1, 7, true);
        if (e) fail(w + '.frequency.perWeek ' + e);
        if (!isInt(p.frequency.restDays) || p.frequency.restDays < 0 || p.frequency.restDays > 6) fail(w + '.frequency.restDays must be a whole number 0..6');
      }
      const steps = Array.isArray(p.steps) ? p.steps : [];
      if (steps.length < 2) fail(w + '.steps must list at least 2 steps');
      steps.forEach((s, k) => {
        const sw = w + '.steps[' + k + ']';
        if (!checkKeys(fail, s, sw, ['exerciseId', 'standard', 'dosage', 'tip'])) return;
        const ex = byId.get(s.exerciseId);
        if (!ex) fail(sw + '.exerciseId is unknown: ' + show(s.exerciseId));
        else if (ex.kind !== 'work') fail(sw + ' must be a work exercise');
        if (!isStr(s.standard)) fail(sw + '.standard must be a non-empty string');
        if (!isStr(s.tip)) fail(sw + '.tip must be a non-empty string');
        dosageErrors(fail, s.dosage, sw + '.dosage', false);
      });
      const stepIds = steps.map(s => isObj(s) && s.exerciseId);
      if (new Set(stepIds).size !== stepIds.length) fail(w + ' lists the same exercise as two steps');
      if (!Array.isArray(p.support)) fail(w + '.support must be an array');
      else {
        if (new Set(p.support).size !== p.support.length) fail(w + '.support has duplicates');
        p.support.forEach(s => {
          if (!has(s)) fail(w + '.support lists an unknown exercise: ' + show(s));
          if (stepIds.includes(s)) fail(w + '.support lists ' + s + ', which is already a step of this path');
        });
      }
      if (!Array.isArray(p.placement) || p.placement.length < 3 || p.placement.length > 5) fail(w + '.placement must have 3 to 5 questions');
      else {
        let last = 0;
        p.placement.forEach((q, k) => {
          const qw = w + '.placement[' + k + ']';
          if (!checkKeys(fail, q, qw, ['q', 'yes'])) return;
          if (!isStr(q.q) || !/\?$/.test(q.q)) fail(qw + '.q must be a question ending in "?"');
          if (!isInt(q.yes) || q.yes < 0 || q.yes >= steps.length) fail(qw + '.yes must be a step index 0..' + (steps.length - 1) + ', got ' + show(q.yes));
          else { if (q.yes < last) fail(qw + '.yes (' + q.yes + ') is lower than the question before it (' + last + ')'); last = q.yes; }
        });
      }
      strList(fail, p.safety, w + '.safety', 1, 6);
    });
  });

  check('exercises: "paths" equals the paths whose steps or support really list the exercise', fail => {
    exercises.filter(isObj).forEach(e => {
      const want = paths.filter(p => isObj(p) && ((Array.isArray(p.steps) && p.steps.some(s => isObj(s) && s.exerciseId === e.id)) ||
        (Array.isArray(p.support) && p.support.includes(e.id)))).map(p => p.id);
      const got = Array.isArray(e.paths) ? e.paths : [];
      if (!same(got.slice().sort(), want.slice().sort())) fail(e.id + '.paths should be ' + show(want) + ', got ' + show(got));
      if (new Set(got).size !== got.length) fail(e.id + '.paths has duplicates');
    });
  });

  /* What a plan row should look like as a library item. */
  function expectedItem(row, slot) {
    if (row[0][0] === '@' && ROUTINE_IDS.includes(row[0].slice(1))) {
      return { slot, block: row[1], routine: row[0].slice(1), minutes: row[2], note: row[3] };
    }
    const opts = row[6] || {};
    const id = row[0] === '@pistol' ? pistolLine[0] : row[0];
    const alt = row[0] === '@pistol' ? pistolLine[1] : (opts.alt || null);
    const ex = byId.get(id);
    const amount = parseAmount(row[3]);
    const rest = parseRest(row[4]);
    return {
      slot, block: row[1], exerciseId: id, altExerciseId: alt, sets: parseSets(row[2]), range: amount.range, unit: amount.unit,
      perSide: amount.perSide, rest: rest.rest, restSec: rest.restSec,
      rir: opts.rir || (ex && ex.kind === 'work' && ex.dosage ? ex.dosage.rir : null),
      note: row[5], optional: Boolean(opts.optional), light: Boolean(opts.light),
    };
  }
  function compareItems(fail, where, items, rows, slotOf) {
    if (!Array.isArray(items)) { fail(where + '.items must be an array'); return; }
    if (items.length !== rows.length) fail(where + ' must have ' + rows.length + ' items (one per plan row), has ' + items.length);
    rows.forEach((row, i) => {
      const got = items[i];
      const want = expectedItem(row, slotOf(i));
      if (!isObj(got)) { if (i < items.length) fail(where + '.items[' + i + '] must be an object'); return; }
      Object.keys(want).forEach(k => {
        if (want[k] === null && k === 'note') { if (!isStr(got.note)) fail(want.slot + '.note must be a non-empty string'); return; }
        if (!same(got[k], want[k])) fail(want.slot + '.' + k + ' should be ' + show(want[k]) + ', got ' + show(got[k]));
      });
      Object.keys(got).forEach(k => { if (!(k in want)) fail(want.slot + ' has an unexpected field "' + k + '"'); });
    });
  }

  check('programmes: exactly home then gym, shape of programmes, days and items, unique slots', fail => {
    if (!same(programmes.map(p => isObj(p) && p.id), ['home', 'gym'])) fail('PROGRAMMES must be exactly [home, gym], got ' + show(programmes.map(p => isObj(p) && p.id)));
    const slots = new Set();
    programmes.forEach((p, i) => {
      const w = 'programme ' + (isObj(p) && isStr(p.id) ? p.id : '#' + i);
      if (!checkKeys(fail, p, w, ['id', 'name', 'summary', 'kit', 'schedule', 'perWeek', 'restDays', 'days'])) return;
      ['name', 'summary'].forEach(k => { if (!isStr(p[k])) fail(w + '.' + k + ' must be a non-empty string'); });
      if (p.kit !== null && !isStr(p.kit)) fail(w + '.kit must be a string or null');
      if (p.schedule !== 'weekly' && p.schedule !== 'flex') fail(w + '.schedule must be "weekly" or "flex"');
      if (p.schedule === 'weekly' && (p.perWeek !== null || p.restDays !== null)) fail(w + ' is weekly, so perWeek and restDays must be null');
      if (p.schedule === 'flex') {
        const e = pairError(p.perWeek, 1, 7, true);
        if (e) fail(w + '.perWeek ' + e);
        if (!isInt(p.restDays) || p.restDays < 0) fail(w + '.restDays must be a whole number');
      }
      const days = Array.isArray(p.days) ? p.days : [];
      if (p.schedule === 'weekly') {
        if (days.length !== 7) fail(w + ' must have exactly 7 days, has ' + days.length);
        const dows = days.map(d => isObj(d) && d.dow).slice().sort();
        if (!same(dows, [0, 1, 2, 3, 4, 5, 6])) fail(w + ' must use each weekday 0..6 exactly once, got ' + show(days.map(d => isObj(d) && d.dow)));
      } else if (days.length !== 1) fail(w + ' must have exactly 1 day, has ' + days.length);
      const dayIds = days.map(d => isObj(d) && d.id);
      if (new Set(dayIds).size !== dayIds.length) fail(w + ' has duplicate day ids');
      days.forEach((d, k) => {
        const dw = isObj(d) && isStr(d.id) ? d.id : w + '.days[' + k + ']';
        if (!checkKeys(fail, d, dw, ['id', 'dow', 'title', 'type', 'minutes', 'note', 'items'])) return;
        if (!isStr(d.title)) fail(dw + '.title must be a non-empty string');
        if (!DAY_TYPES.includes(d.type)) fail(dw + '.type must be one of ' + DAY_TYPES.join('|'));
        if (p.schedule === 'flex' ? d.dow !== null : !(isInt(d.dow) && d.dow >= 0 && d.dow <= 6)) fail(dw + '.dow must be ' + (p.schedule === 'flex' ? 'null' : '0..6'));
        if (d.minutes !== null && !(isNum(d.minutes) && d.minutes > 0)) fail(dw + '.minutes must be a positive number or null');
        if (d.note !== null && !isStr(d.note)) fail(dw + '.note must be a string or null');
        const items = Array.isArray(d.items) ? d.items : null;
        if (!items) { fail(dw + '.items must be an array'); return; }
        if (d.type === 'rest' && (items.length !== 0 || !isStr(d.note))) fail(dw + ' is a rest day: it needs items [] and a note');
        if (d.type !== 'rest' && items.length === 0) fail(dw + ' has no items');
        items.forEach((it, n) => {
          const iw = isObj(it) && isStr(it.slot) ? it.slot : dw + '.items[' + n + ']';
          if (!isObj(it)) { fail(iw + ' must be an object'); return; }
          if (!isStr(it.slot)) fail(iw + ' has no slot');
          else { if (slots.has(it.slot)) fail('duplicate slot: ' + it.slot); slots.add(it.slot); }
          if ('routine' in it) {
            checkKeys(fail, it, iw, ['slot', 'block', 'routine', 'minutes', 'note']);
            if (!ROUTINE_BLOCKS.includes(it.block)) fail(iw + '.block must be one of ' + ROUTINE_BLOCKS.join('|'));
            if (!ROUTINE_IDS.includes(it.routine) || !isObj(routines[it.routine])) fail(iw + '.routine is unknown: ' + show(it.routine));
            if (!(isNum(it.minutes) && it.minutes > 0)) fail(iw + '.minutes must be a positive number');
            if (!isStr(it.note)) fail(iw + '.note must be a non-empty string');
            return;
          }
          checkKeys(fail, it, iw, ['slot', 'block', 'exerciseId', 'altExerciseId', 'sets', 'range', 'unit', 'perSide', 'rest', 'restSec', 'rir', 'note', 'optional', 'light']);
          if (!ITEM_BLOCKS.includes(it.block)) fail(iw + '.block must be one of ' + ITEM_BLOCKS.join('|'));
          const ex = byId.get(it.exerciseId);
          const alt = it.altExerciseId === null ? null : byId.get(it.altExerciseId);
          if (!ex) fail(iw + '.exerciseId is unknown: ' + show(it.exerciseId));
          if (it.altExerciseId !== null && !alt) fail(iw + '.altExerciseId is unknown: ' + show(it.altExerciseId));
          if (it.altExerciseId !== null && it.altExerciseId === it.exerciseId) fail(iw + '.altExerciseId repeats the exercise itself');
          const es = pairError(it.sets, 1, 12, true);
          if (es) fail(iw + '.sets ' + es);
          const er = pairError(it.range, 1, 3600, false);
          if (er) fail(iw + '.range ' + er);
          if (!['reps', 'sec', 'min'].includes(it.unit)) fail(iw + '.unit must be reps, sec or min');
          else if (ex && it.unit !== 'min' && it.unit !== ex.unit) fail(iw + '.unit is ' + it.unit + ' but ' + ex.id + ' is measured in ' + ex.unit);
          if (alt && ex && (alt.unit !== ex.unit || alt.perSide !== ex.perSide)) fail(iw + ': the alternative ' + alt.id + ' is not measured the same way as ' + ex.id);
          if (typeof it.perSide !== 'boolean') fail(iw + '.perSide must be true or false');
          else if (ex && it.perSide !== ex.perSide) fail(iw + '.perSide is ' + it.perSide + ' but ' + ex.id + '.perSide is ' + ex.perSide);
          if (it.rest !== null && !isStr(it.rest)) fail(iw + '.rest must be a string or null');
          if (it.restSec !== null && !(isNum(it.restSec) && it.restSec > 0)) fail(iw + '.restSec must be a positive number or null');
          if ((it.rest === null) !== (it.restSec === null)) fail(iw + ': rest and restSec must both be set or both be null');
          if (it.rir !== null) { const e = pairError(it.rir, 0, 5, true); if (e) fail(iw + '.rir ' + e); }
          if (typeof it.note !== 'string') fail(iw + '.note must be a string');
          ['optional', 'light'].forEach(f => { if (typeof it[f] !== 'boolean') fail(iw + '.' + f + ' must be true or false'); });
        });
      });
    });
  });

  check('home week: reproduces the source plan row by row (items per day 7, 8, 8, 3, 7, 6, 0)', fail => {
    const p = programmes.find(x => isObj(x) && x.id === 'home');
    if (!p) { fail('no home programme'); return; }
    if (p.name !== 'Home week') fail('home.name must be "Home week"');
    if (p.schedule !== 'weekly') fail('home.schedule must be "weekly"');
    if (p.kit !== HOME_KIT) fail('home.kit must be the Kit sentence from the plan, got ' + show(p.kit));
    const days = Array.isArray(p.days) ? p.days : [];
    if (!same(days.map(d => isObj(d) && d.id), PLAN_HOME.map(d => d.id))) fail('home day ids must be ' + PLAN_HOME.map(d => d.id).join(', '));
    PLAN_HOME.forEach(plan => {
      const d = days.find(x => isObj(x) && x.id === plan.id);
      if (!d) { fail('missing day ' + plan.id); return; }
      ['dow', 'title', 'type', 'minutes'].forEach(k => { if (d[k] !== plan[k]) fail(plan.id + '.' + k + ' should be ' + show(plan[k]) + ', got ' + show(d[k])); });
      if ('note' in plan && d.note !== plan.note) fail(plan.id + '.note should be ' + show(plan.note) + ', got ' + show(d.note));
      compareItems(fail, plan.id, d.items, plan.rows, i => plan.id + '-' + (i + 1));
    });
  });

  check('gym week: flex schedule, one session with the 11 source plan items', fail => {
    const p = programmes.find(x => isObj(x) && x.id === 'gym');
    if (!p) { fail('no gym programme'); return; }
    const want = { name: 'Gym week', schedule: 'flex', perWeek: [2, 3], restDays: 1, kit: null };
    Object.keys(want).forEach(k => { if (!same(p[k], want[k])) fail('gym.' + k + ' should be ' + show(want[k]) + ', got ' + show(p[k])); });
    RULES.howOften.replace(/\.$/, '').split('. ').forEach(part => {
      if (!isStr(p.summary) || !p.summary.includes(part)) fail('gym.summary must carry the plan\'s "How often" rule, missing: ' + part);
    });
    const d = Array.isArray(p.days) ? p.days[0] : null;
    if (!isObj(d)) { fail('gym has no day'); return; }
    const wantDay = { id: 'gym-session', dow: null, title: 'Calisthenics session', type: 'skill', minutes: 65 };
    Object.keys(wantDay).forEach(k => { if (d[k] !== wantDay[k]) fail('gym-session.' + k + ' should be ' + show(wantDay[k]) + ', got ' + show(d[k])); });
    compareItems(fail, 'gym-session', d.items, PLAN_GYM, i => 'gym-' + (i + 1));
  });

  check('routines: warm-up and cool-down match the source plan; mobility lists the four stretches', fail => {
    if (!same(Object.keys(routines), ROUTINE_IDS)) fail('ROUTINES keys must be ' + ROUTINE_IDS.join(', ') + ', got ' + Object.keys(routines).join(', '));
    ROUTINE_IDS.forEach(id => {
      const r = routines[id];
      if (!checkKeys(fail, r, 'routine ' + id, ['id', 'name', 'minutes', 'items'])) return;
      if (r.id !== id) fail('routine ' + id + '.id must be ' + show(id));
      if (!isStr(r.name)) fail('routine ' + id + '.name must be a non-empty string');
      if (!(isNum(r.minutes) && r.minutes > 0)) fail('routine ' + id + '.minutes must be a positive number');
      if (id in ROUTINE_MINUTES && r.minutes !== ROUTINE_MINUTES[id]) fail('routine ' + id + '.minutes should be ' + ROUTINE_MINUTES[id]);
      const items = Array.isArray(r.items) ? r.items : [];
      items.forEach((it, i) => {
        const w = 'routine ' + id + '.items[' + i + ']';
        if (!checkKeys(fail, it, w, ['exerciseId', 'dose', 'sets', 'note'])) return;
        if (!has(it.exerciseId)) fail(w + '.exerciseId is unknown: ' + show(it.exerciseId));
        if (!isStr(it.dose)) fail(w + '.dose must be a non-empty string');
        if (!isInt(it.sets) || it.sets < 1) fail(w + '.sets must be a whole number of at least 1');
        if (!isStr(it.note)) fail(w + '.note must be a non-empty string');
      });
      const plan = PLAN_ROUTINES[id];
      if (id === 'mobility') {
        if (!same(items.map(it => isObj(it) && it.exerciseId), plan)) fail('routine mobility must list ' + plan.join(', ') + ' in that order');
        return;
      }
      const want = plan.map(([exerciseId, sets, dose, note]) => ({ exerciseId, dose, sets, note }));
      if (items.length !== want.length) fail('routine ' + id + ' must have ' + want.length + ' items, has ' + items.length);
      want.forEach((wantItem, i) => {
        Object.keys(wantItem).forEach(k => {
          if (!isObj(items[i]) || items[i][k] !== wantItem[k]) fail('routine ' + id + ' item ' + (i + 1) + '.' + k + ' should be ' + show(wantItem[k]) + ', got ' + show(isObj(items[i]) ? items[i][k] : undefined));
        });
      });
    });
  });

  check('glossary: every required term, 1 or 2 sentences each, RIR explained for holds', fail => {
    const g = Array.isArray(lib.GLOSSARY) ? lib.GLOSSARY : [];
    const terms = [];
    g.forEach((entry, i) => {
      if (!checkKeys(fail, entry, 'GLOSSARY[' + i + ']', ['term', 'text'])) return;
      if (!isStr(entry.term)) { fail('GLOSSARY[' + i + '].term must be a non-empty string'); return; }
      if (terms.includes(entry.term.toLowerCase())) fail('duplicate glossary term: ' + entry.term);
      terms.push(entry.term.toLowerCase());
      if (!isStr(entry.text)) fail('glossary "' + entry.term + '" has no text');
      else if (sentences(entry.text) < 1 || sentences(entry.text) > 2) fail('glossary "' + entry.term + '" must be 1 or 2 sentences (found ' + sentences(entry.text) + ')');
    });
    GLOSSARY_TERMS.forEach(t => {
      const hit = terms.some(term => term === t || term.startsWith(t + ' ') || term.startsWith(t + ' (') || term.split(/[ (),]+/).includes(t));
      if (!hit) fail('glossary is missing the term: ' + t);
    });
    const rir = g.find(entry => isObj(entry) && /^rir\b/i.test(String(entry.term)));
    if (rir && !(/hold/i.test(rir.text) && /second/i.test(rir.text))) fail('the RIR entry must explain how to use it for holds (2 to 3 second chunks)');
    const kip = g.find(entry => isObj(entry) && /kipping/i.test(String(entry.term)));
    if (kip && !/avoid|strict|do not|leave/i.test(kip.text)) fail('the kipping entry must say why you avoid it here');
  });

  check('rules: the plan\'s three rules, verbatim', fail => {
    if (!checkKeys(fail, lib.RULES, 'RULES', ['goldenRule', 'moveUpWhen', 'howOften'])) return;
    Object.keys(RULES).forEach(k => { if (lib.RULES[k] !== RULES[k]) fail('RULES.' + k + ' should be ' + show(RULES[k]) + ', got ' + show(lib.RULES[k])); });
  });

  check('helpers: exercise(), path(), programme(), routine(), chain()', fail => {
    exercises.filter(isObj).forEach(e => { if (lib.exercise(e.id) !== e) fail('exercise("' + e.id + '") must return the entry from EXERCISES'); });
    paths.filter(isObj).forEach(p => { if (lib.path(p.id) !== p) fail('path("' + p.id + '") must return the entry from PATHS'); });
    programmes.filter(isObj).forEach(p => { if (lib.programme(p.id) !== p) fail('programme("' + p.id + '") must return the entry from PROGRAMMES'); });
    ROUTINE_IDS.forEach(id => { if (lib.routine(id) !== routines[id]) fail('routine("' + id + '") must return ROUTINES.' + id); });
    ['exercise', 'path', 'programme', 'routine'].forEach(fn => {
      ['no-such-id', '', undefined, null, 'constructor', 'toString', '__proto__'].forEach(bad => {
        if (lib[fn](bad) !== undefined) fail(fn + '(' + show(bad) + ') must return undefined');
      });
    });
    exercises.filter(isObj).forEach(e => {
      let first = e;
      const guard = new Set();
      while (first.prev !== null && byId.get(first.prev) && !guard.has(first.id)) { guard.add(first.id); first = byId.get(first.prev); }
      const want = [];
      for (let cur = first; cur && !want.includes(cur.id); cur = byId.get(cur.next)) want.push(cur.id);
      const got = lib.chain(e.id);
      if (!Array.isArray(got) || !same(got, want)) { fail('chain("' + e.id + '") should be ' + show(want) + ', got ' + show(got)); return; }
      got.push('tampered');
      if (lib.chain(e.id).includes('tampered')) fail('chain("' + e.id + '") must return a fresh array each call');
    });
    if (has('planche-lean') && !same(lib.chain('planche-lean'), ['planche-lean'])) fail('chain() of a lone exercise must be [id]');
    ['no-such-id', undefined, 'constructor'].forEach(bad => {
      const got = lib.chain(bad);
      if (!Array.isArray(got) || got.length !== 0) fail('chain(' + show(bad) + ') must return [] for an unknown id, got ' + show(got));
    });
  });

  check('programmes and routines: no text names a weekday (the week can start on any day, see CaliLogic.setFirstDay)', fail => {
    const DAY = /\b(mon|tues|wednes|thurs|fri|satur|sun)days?\b|\bweekend/i;
    const SHORT = /\b(Mon|Tues?|Weds?|Thur?s?|Fri|Sat|Sun)\b/;        // "than on Tue." (as written, so "sat down" is fine)
    allStrings({ PROGRAMMES: lib.PROGRAMMES, ROUTINES: lib.ROUTINES }, '', []).forEach(([where, s]) => {
      if (/\.(id|slot)$/.test(where)) return;                     // 'home-mon' and 'home-mon-3' are names, not text
      if (DAY.test(s) || SHORT.test(s)) fail(where + ' names a weekday, which is wrong once the week is moved: ' + s);
    });
  });

  check('strings: no emoji, no angle brackets, no stray whitespace, en dash between numbers', fail => {
    allStrings({ CATEGORIES: lib.CATEGORIES, EXERCISES: lib.EXERCISES, PATHS: lib.PATHS, PROGRAMMES: lib.PROGRAMMES,
      ROUTINES: lib.ROUTINES, GLOSSARY: lib.GLOSSARY, RULES: lib.RULES }, '', []).forEach(([where, s]) => {
      if (s.length === 0) return;
      if (/[<>]/.test(s)) fail(where + ' contains an angle bracket: ' + s);
      if (EMOJI.test(s)) fail(where + ' contains an emoji or pictograph: ' + s);
      if (s !== s.trim()) fail(where + ' has leading or trailing whitespace: ' + show(s));
      if (/\s{2,}|[\t\r\n ]/.test(s)) fail(where + ' has a double space, tab, line break or non-breaking space: ' + show(s));
      if (/\d-\d/.test(s) && !/(^|\.)(id|slot|exerciseId|altExerciseId|prev|next|routine)$|\.(alt|paths|support)\[\d+\]$/.test(where)) fail(where + ' uses a plain hyphen between numbers (use an en dash or "to"): ' + s);
      if (/[‘’“”]/.test(s)) fail(where + ' uses curly quotes (the plan uses straight ones): ' + s);
    });
  });

  check('safety and technique rules: wall HSPU exit, frog stand hips, placement standards, risk flags', fail => {
    const ex = id => lib.EXERCISES.find(e => e.id === id);
    const hspuNeg = ex('wall-hspu-negative');
    if (!hspuNeg || !hspuNeg.setup.some(t => /back to the wall/.test(t)) || !hspuNeg.cues.some(t => /step your feet down/.test(t))) fail('wall-hspu-negative must teach a back-to-wall kick-up and a step down in front at the bottom');
    if (hspuNeg && hspuNeg.setup.concat(hspuNeg.cues).some(t => /wall walk/i.test(t))) fail('wall-hspu-negative must not use a chest-to-wall wall walk (no safe exit from the bottom)');
    const hspu = ex('wall-hspu');
    if (!hspu || !hspu.setup.some(t => /coming?s+down|come down/.test(t))) fail('wall-hspu setup must say to learn coming down before kicking up');
    const frog = ex('frog-stand');
    if (!frog || frog.cues.some(t => /hips low/i.test(t)) || !frog.cues.some(t => /hips high/i.test(t))) fail('frog-stand cues must lift the hips high, never keep them low');
    const hp = lib.PATHS.find(x => x.id === 'hspu');
    if (!hp || !/4 sets of 10/.test(hp.placement[1].q) || !/3 sets of 10/.test(hp.placement[2].q)) fail('hspu placement questions 2 and 3 must match the step standards (4 sets of 10, 3 sets of 10)');
    ['tuck-l-sit', 'one-leg-l-sit', 'l-sit', 'tuck-front-lever', 'advanced-tuck-front-lever', 'one-leg-front-lever', 'straddle-front-lever', 'front-lever'].forEach(id => {
      if (!ex(id) || !ex(id).safety) fail(id + ' needs a one-sentence safety note');
    });
    ['advanced-tuck-front-lever', 'one-leg-front-lever', 'straddle-front-lever', 'front-lever'].forEach(id => {
      if (ex(id) && ex(id).safety && !/elbow/.test(ex(id).safety)) fail(id + ' safety must mention the elbows (straight-arm pulling)');
    });
    ['tuck-l-sit', 'one-leg-l-sit', 'l-sit'].forEach(id => {
      if (ex(id) && ex(id).safety && !/slide or tip/.test(ex(id).safety)) fail(id + ' safety must warn about chairs that slide or tip');
    });
    const lp = lib.PATHS.find(x => x.id === 'lsit');
    if (!lp || lp.equipment.indexOf('parallettes') < 0) fail('lsit path equipment must include parallettes (the v-sit step needs them)');
    if (ex('tuck-front-lever') && ex('tuck-front-lever').level < 3) fail('tuck-front-lever must be level 3 or more (harder than tuck-back-lever)');
  });

  return results;
}

/* ------------------------------------------------------------------ self-test ---- */

/*
 * Each entry breaks a freshly loaded library in one way and names (part of) the check that must catch it.
 * [description, part of the expected check name, mutate(lib, loaded)]
 */
function selfTestCases() {
  const ex = (lib, id) => lib.EXERCISES.find(e => e.id === id);
  const day = (lib, id) => lib.PROGRAMMES[0].days.find(d => d.id === id);
  const gym = lib => lib.PROGRAMMES[1];
  return [
    ['a required exercise is missing', 'every required id present', lib => { lib.EXERCISES.splice(lib.EXERCISES.findIndex(e => e.id === 'easy-walk'), 1); }],
    ['two exercises share an id', 'unique kebab-case ids', lib => { lib.EXERCISES.push(Object.assign({}, ex(lib, 'push-up'))); }],
    ['an id is not kebab-case', 'unique kebab-case ids', lib => { ex(lib, 'easy-walk').id = 'Easy_Walk'; }],
    ['seven extra exercises', 'every required id present', lib => { for (let i = 0; i < 7; i++) lib.EXERCISES.push(Object.assign({}, ex(lib, 'chin-up'), { id: 'extra-' + i })); }],
    ['wrong unit on a required exercise', 'every required id present', lib => { ex(lib, 'wall-walk').unit = 'sec'; }],
    ['unknown category', 'exercises: shape', lib => { ex(lib, 'chin-up').category = 'arms'; }],
    ['a cue longer than 110 characters', 'exercises: shape', lib => { ex(lib, 'chin-up').cues[0] = 'x'.repeat(111); }],
    ['only two cues', 'exercises: shape', lib => { ex(lib, 'chin-up').cues.length = 2; }],
    ['a mistake without "Mistake - fix"', 'exercises: shape', lib => { ex(lib, 'chin-up').mistakes[0] = 'Half reps'; }],
    ['a mistake longer than 130 characters', 'exercises: shape', lib => { ex(lib, 'chin-up').mistakes[0] = 'Half reps - ' + 'x'.repeat(120); }],
    ['dosage range with min above max', 'exercises: shape', lib => { ex(lib, 'chin-up').dosage.range = [10, 6]; }],
    ['dosage without perWeek', 'exercises: shape', lib => { delete ex(lib, 'chin-up').dosage.perWeek; }],
    ['a work exercise without a goal', 'exercises: shape', lib => { ex(lib, 'chin-up').goal = null; }],
    ['a drill with a goal', 'exercises: shape', lib => { ex(lib, 'childs-pose').goal = 30; }],
    ['an unknown field', 'exercises: shape', lib => { ex(lib, 'chin-up').video = 'x'; }],
    ['a muscle outside the list', 'exercises: shape', lib => { ex(lib, 'chin-up').muscles[0] = 'traps'; }],
    ['level 6', 'exercises: shape', lib => { ex(lib, 'front-lever').level = 6; }],
    ['a two-sentence summary', 'exercises: shape', lib => { ex(lib, 'chin-up').summary += ' It is good.'; }],
    ['next without nextWhen', 'exercises: shape', lib => { ex(lib, 'tuck-l-sit').nextWhen = null; }],
    ['alt points at an unknown exercise', 'references resolve', lib => { ex(lib, 'pull-up').alt.push('lat-pulldown'); }],
    ['next points at an unknown exercise', 'references resolve', lib => { ex(lib, 'v-sit').next = 'manna'; ex(lib, 'v-sit').nextWhen = 'x.'; }],
    ['next and prev disagree', 'mutually consistent', lib => { ex(lib, 'tuck-l-sit').next = 'l-sit'; }],
    ['a cycle', 'mutually consistent', lib => { ex(lib, 'v-sit').next = 'support-hold'; ex(lib, 'v-sit').nextWhen = 'x.'; ex(lib, 'support-hold').prev = 'v-sit'; }],
    ['the harder step has a lower level', 'mutually consistent', lib => { ex(lib, 'full-planche').level = 1; }],
    ['a required line is cut', 'required lines', lib => { ex(lib, 'wall-walk').next = null; ex(lib, 'wall-walk').nextWhen = null; ex(lib, 'wall-handstand-hold').prev = null; }],
    ['a foundation exercise joins a line', 'required lines', lib => { ex(lib, 'planche-lean').next = 'frog-stand'; }],
    ['a goal value differs', 'goals', lib => { ex(lib, 'pike-push-up').goal = 12; }],
    ['a goal phase uses a plain hyphen', 'goals', lib => { ex(lib, 'support-hold').goalPhase = 'Weeks 1-4'; }],
    ['a goal phase on a non-goal exercise', 'goals', lib => { ex(lib, 'chin-up').goalPhase = 'Weeks 1–8'; }],
    ['path steps out of order', 'required steps', lib => { lib.PATHS[0].steps.reverse(); }],
    ['a path is missing', 'required steps', lib => { lib.PATHS.pop(); }],
    ['planche support lost the planche lean', 'required steps', lib => { const p = lib.PATHS[1]; p.support = p.support.filter(s => s !== 'planche-lean'); }],
    ['a tagline longer than 60 characters', 'paths: shape', lib => { lib.PATHS[0].tagline = 'x'.repeat(61); }],
    ['placement indexes go down', 'paths: shape', lib => { const q = lib.PATHS[1].placement; q[q.length - 1].yes = 0; }],
    ['placement index past the last step', 'paths: shape', lib => { const q = lib.PATHS[0].placement; q[q.length - 1].yes = 99; }],
    ['only two placement questions', 'paths: shape', lib => { lib.PATHS[0].placement.length = 2; }],
    ['support lists an unknown exercise', 'paths: shape', lib => { lib.PATHS[0].support.push('handstand-shrug'); }],
    ['a step dosage with min above max', 'paths: shape', lib => { lib.PATHS[2].steps[1].dosage.restSec = [90, 60]; }],
    ['a prerequisite points at an unknown exercise', 'paths: shape', lib => { lib.PATHS[0].prerequisites[0].exerciseId = 'bench-press'; }],
    ['exercise.paths is stale', '"paths" equals', lib => { ex(lib, 'planche-lean').paths = []; }],
    ['a weekday is used twice', 'programmes: exactly', lib => { day(lib, 'home-sun').dow = 1; }],
    ['a home day is missing', 'programmes: exactly', lib => { lib.PROGRAMMES[0].days.pop(); }],
    ['a third programme', 'programmes: exactly', lib => { lib.PROGRAMMES.push(Object.assign({}, lib.PROGRAMMES[1], { id: 'park' })); }],
    ['two items share a slot', 'programmes: exactly', lib => { day(lib, 'home-tue').items[1].slot = 'home-mon-2'; }],
    ['an item names an unknown alternative', 'programmes: exactly', lib => { day(lib, 'home-tue').items[1].altExerciseId = 'lat-pulldown'; }],
    ['an item range with min above max', 'programmes: exactly', lib => { day(lib, 'home-tue').items[1].range = [10, 6]; }],
    ['an item is missing "light"', 'programmes: exactly', lib => { delete day(lib, 'home-tue').items[1].light; }],
    ['sets changed on a home row', 'home week', lib => { day(lib, 'home-mon').items[2].sets = [4, 4]; }],
    ['one character changed in a "How to do it" note', 'home week', lib => { const it = day(lib, 'home-wed').items[1]; it.note = it.note.replace('FRONT', 'front'); }],
    ['rest text with a plain hyphen', 'home week', lib => { day(lib, 'home-mon').items[2].rest = '60-90s'; }],
    ['restSec not the midpoint', 'home week', lib => { day(lib, 'home-mon').items[2].restSec = 60; }],
    ['the light row lost its RIR', 'home week', lib => { day(lib, 'home-mon').items[4].rir = [1, 2]; }],
    ['an extra row on Saturday', 'home week', lib => { day(lib, 'home-sat').items.push(Object.assign({}, day(lib, 'home-mon').items[6], { slot: 'home-sat-7' })); }],
    ['a day title changed', 'home week', lib => { day(lib, 'home-fri').title = 'Skill B'; }],
    ['the rest day note changed', 'home week', lib => { day(lib, 'home-sun').note = 'Rest.'; }],
    ['the kit sentence changed', 'home week', lib => { lib.PROGRAMMES[0].kit = 'A bar.'; }],
    ['a gym row is no longer optional', 'gym week', lib => { gym(lib).days[0].items[3].optional = false; }],
    ['gym sessions per week changed', 'gym week', lib => { gym(lib).perWeek = [3, 4]; }],
    ['gym summary lost the "How often" rule', 'gym week', lib => { gym(lib).summary = 'Train when you like.'; }],
    ['a warm-up dose changed', 'routines', lib => { lib.ROUTINES.warmup.items[0].dose = '10 each way'; }],
    ['a routine item names an unknown exercise', 'routines', lib => { lib.ROUTINES.mobility.items[0].exerciseId = 'cat-cow'; }],
    ['a cool-down row is missing', 'routines', lib => { lib.ROUTINES.cooldown.items.pop(); }],
    ['a glossary term is missing', 'glossary', lib => { lib.GLOSSARY = lib.GLOSSARY.filter(g => !/deload/i.test(g.term)); }],
    ['a three-sentence glossary entry', 'glossary', lib => { lib.GLOSSARY[3].text += ' More. And more.'; }],
    ['a rule was reworded', 'rules', lib => { lib.RULES.goldenRule = 'Stop when form breaks.'; }],
    ['chain() returns nothing', 'helpers', lib => { lib.chain = () => []; }],
    ['exercise() finds inherited names', 'helpers', lib => { const real = lib.exercise; lib.exercise = id => (id === 'constructor' ? {} : real(id)); }],
    ['an angle bracket in a string', 'strings', lib => { ex(lib, 'chin-up').practice = 'Use <b>full</b> range.'; }],
    ['an emoji in a string', 'strings', lib => { lib.GLOSSARY[0].text += ' \u{1F4AA}'; }],
    ['a trailing space', 'strings', lib => { lib.PATHS[0].timeline += ' '; }],
    ['wall HSPU negative tells you to wall walk again', 'safety and technique', lib => { ex(lib, 'wall-hspu-negative').setup[1] = 'Get into a wall handstand by wall walking up.'; }],
    ['frog stand cue says hips low', 'safety and technique', lib => { ex(lib, 'frog-stand').cues[3] = 'Keep your hips low and your back rounded.'; }],
    ['hspu placement drops to one set of 10', 'safety and technique', lib => { lib.PATHS[0].placement[1].q = 'Can you do 10 pike push-ups?'; }],
    ['front lever safety removed', 'safety and technique', lib => { ex(lib, 'straddle-front-lever').safety = null; }],
    ['tuck L-sit chair safety removed', 'safety and technique', lib => { ex(lib, 'tuck-l-sit').safety = null; }],
    ['a second global', 'library loads', (lib, loaded) => { loaded.windowKeys.push('CaliHelpers'); }],
  ];
}

function runSelfTest(file, quiet) {
  let bad = 0;
  const clean = validate(loadLibrary(file)).filter(r => r.failures.length);
  if (clean.length) {
    console.log('FAIL - self-test needs a library that passes first; failing checks: ' + clean.map(r => r.name).join(' | '));
    return 1;
  }
  const cases = selfTestCases();
  cases.forEach(([what, expect, mutate]) => {
    const loaded = loadLibrary(file);
    let caught = [];
    let error = null;
    try {
      mutate(loaded.lib, loaded);
      caught = validate(loaded).filter(r => r.failures.length).map(r => r.name);
    } catch (err) { error = err; }
    const ok = !error && caught.some(name => name.includes(expect));
    if (!ok) bad++;
    if (!ok || !quiet) {
      console.log((ok ? 'ok   - ' : 'FAIL - ') + 'catches: ' + what + (ok ? '' : error ? '  (crashed: ' + error.message + ')' :
        '  (expected a failure in "' + expect + '", got ' + (caught.length ? caught.join(' | ') : 'no failure at all') + ')'));
    }
  });
  console.log('validate-library self-test: ' + cases.length + ' broken libraries, ' + (cases.length - bad) + ' caught, ' + bad + ' missed');
  return bad ? 1 : 0;
}

/* ------------------------------------------------------------------ command line ---- */

function main() {
  const args = process.argv.slice(2);
  const quiet = args.includes('--quiet');
  const file = path.resolve(args.find(a => !a.startsWith('--')) || DEFAULT_LIB);
  let loaded;
  try { loaded = loadLibrary(file); }
  catch (err) {
    console.log('FAIL - could not load ' + file);
    console.log('       ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n       ') : err));
    process.exit(2);
  }
  if (args.includes('--self-test')) process.exit(runSelfTest(file, quiet));

  const results = validate(loaded);
  let failed = 0;
  results.forEach(r => {
    if (r.failures.length) failed++;
    if (r.failures.length || !quiet) console.log((r.failures.length ? 'FAIL - ' : 'ok   - ') + r.name);
    r.failures.forEach(f => console.log('         ' + f));
  });
  const lib = loaded.lib || {};
  const exs = Array.isArray(lib.EXERCISES) ? lib.EXERCISES : [];
  const work = exs.filter(e => e && e.kind === 'work').length;
  console.log('validate-library: ' + results.length + ' checks, ' + failed + ' failed  (' + exs.length + ' exercises: ' + work + ' work + ' +
    (exs.length - work) + ' drills, ' + (Array.isArray(lib.PATHS) ? lib.PATHS.length : 0) + ' paths, ' +
    (Array.isArray(lib.PROGRAMMES) ? lib.PROGRAMMES.length : 0) + ' programmes)');
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();
else module.exports = { loadLibrary, validate, DEFAULT_LIB };
