/*
 * js/figure-core.js  ->  window.CaliFigureCore                                   FIGURE POSE FORMAT v1
 *
 * The maths core of CaliLog's animated side-view exercise figure. It turns a POSE into joint positions
 * (forward and inverse kinematics), blends key poses around a loop, checks exercise specs (lint) and keeps
 * the registry of exercises. Renderers only draw what solve() / sample() return.
 * Pure maths: no DOM, no console, no timers. Works as a classic <script> (also from file://) and in Node:
 *     const win = {}; vm.runInNewContext(fs.readFileSync('js/figure-core.js', 'utf8'), { window: win });
 *     const Core = win.CaliFigureCore;
 * To LOOK at poses use tools/contact-sheet.html (read its header). Tests: node tools/test-figure-core.js
 *
 * This header is the complete reference for pose authors and renderer authors.
 *
 * =========================================================================================================
 * 1. COORDINATES
 *    "Figure units" are roughly centimetres of a 175 cm person. x grows to the RIGHT, y grows UP, the floor
 *    is y = 0. All angles are degrees, measured counter-clockwise from the +x axis ("world angle"):
 *    0 = right, 90 = up, 180 = left, -90 (or 270) = down. dir(a) means the unit vector [cos a, sin a].
 *
 * 2. BODY  (fixed segment lengths, CaliFigureCore.BODY)
 *    torso 52 (hip joint to the chest point at the base of the neck), neck 8, headR 10.5,
 *    upperArm 30 (shoulder to elbow), foreArm 32 (elbow to the grip point = centre of the palm),
 *    hand 9 (drawn length of the hand), thigh 44 (hip to knee), shin 43 (knee to ankle),
 *    foot 15 (ankle to toe tip, along the foot), heel 5 (ankle to heel, backwards along the foot),
 *    ankleH 7 (height of the ankle joint above the sole).
 *    Standing upright: ankle y 7, knee 50, hip 94, chest 146, head centre 164.5, crown 175.
 *    A straight arm reaches 62 from the shoulder, a straight leg 87 from the hip.
 *
 * 3. FRONT OF THE BODY
 *    The figure is never mirrored. Its front (chest, belly, kneecaps, toes) is on the CLOCKWISE side of the
 *    hip-to-chest direction: front unit vector F = dir(torso - 90).
 *      torso  90  standing upright, faces +x          torso 180  lying on the back, head toward -x
 *      torso   0  face-down plank, head toward +x     torso -90  handstand (hips above shoulders), faces -x
 *
 * 4. POSE
 *    {
 *      hip:   [x, y]  REQUIRED. Hip joint position.
 *      torso: deg     REQUIRED. World angle of the hip-to-chest direction.
 *      spine: number  default 0, range -1..1. Drawing-only curvature; end points do not move. Positive =
 *                     flexed / rounded back (hollow body, tucks), negative = extended / arched. The torso
 *                     is drawn as a quadratic curve hip -> chest whose control point is the midpoint moved
 *                     by -spine * 10 * F (so toward the BACK when positive).
 *      head:  deg     default 0. Neck angle relative to the torso line: head direction = dir(torso - head).
 *                     Positive = chin toward the chest (toward the front), negative = looking up / back.
 *      shrug: number  default 0, range -6..8. Moves the shoulder joint along the torso axis: positive =
 *                     toward the ears (elevated, dead hang), negative = pushed down (depressed, support).
 *      reach: number  default 0, range -5..6. Moves the shoulder joint toward the front (positive =
 *                     protracted / rounded forward, planche lean) or the back (negative = retracted).
 *      arm:   LIMB    both arms; or armNear and armFar separately (near = the side drawn on top).
 *      leg:   LIMB    both legs; or legNear and legFar. (arm + armFar is fine: armFar overrides arm.)
 *    }
 *    Derived points: chest = hip + 52*dir(torso).  shoulder (root of both arms) = chest + shrug*dir(torso)
 *    + reach*F.  neck top = chest + 8*dir(torso - head).  head centre = chest + 18.5*dir(torso - head).
 *    Legs attach at hip.
 *    spine, shrug, reach and len are CLAMPED to their ranges (lint warns when a value is outside).
 *    A limb that is not given at all is drawn straight along the torso line, pointing from the chest
 *    toward the hip ({ a: torso + 180, b: torso + 180 }): arms by the sides, legs in line with the body.
 *
 * 5. LIMB   (two modes; within one exercise a given limb must use the same mode in every frame)
 *    IK: { to: [x, y], bend: +1 | -1 }
 *        "to" is where the END of the limb should be: the grip point (centre of the palm) for arms, the
 *        ANKLE joint for legs. The middle joint (elbow / knee) is solved so both segments keep their
 *        length. "bend" picks the side of the root-to-target line on which the middle joint sits:
 *        +1 = the counter-clockwise side (to the left when travelling from root to target), -1 = the
 *        clockwise side. Omitted: legs +1, arms -1. Because the figure is never mirrored these defaults
 *        fold the knee and the elbow the anatomical way in every body orientation (standing, hanging,
 *        plank, handstand, lying), so normally leave bend out; it is only needed for unusual arm
 *        positions (hands behind the back).
 *        Solve: v = to - root; d = clamp(|v|, |L1 - L2| + 0.01, L1 + L2 - 0.01); a = atan2(v) (0 when
 *        |v| is ~0); A = acos(clamp((L1*L1 + d*d - L2*L2) / (2*L1*d), -1, 1)); mid = root + L1*dir(a +
 *        bend*A); end = root + d*dir(a); miss = | |v| - d |.
 *        So an out-of-reach target gives a straight limb pointing at it that stops short (lint reports
 *        misses over 1.5). A target exactly 62 (arm) or 87 (leg) away gives a straight limb, miss 0.01.
 *    FK: { a: deg, b: deg }
 *        World angles of the upper segment (shoulder-to-elbow / hip-to-knee) and of the lower segment
 *        (elbow-to-grip / knee-to-ankle). A straight limb has a === b.
 *        mid = root + L1*dir(a); end = mid + L2*dir(b).
 *    Optional on either mode:
 *        len:  number, default 1, range 0.35..1. Foreshortening factor that scales BOTH segments, for
 *              limbs that point toward or away from the viewer (straddled legs, arms out to the side).
 *              The hand and the foot keep their size.
 *        hand: deg (arms only). World angle the hand points along (wrist to fingers). Default: the
 *              forearm direction (elbow to grip). Drawn hand tip = end + 9*dir(hand).
 *        toe:  deg (legs only). World angle of the foot (heel to toe). Default: shin direction + 90,
 *              where shin direction is the world angle of knee-to-ankle (a neutral ankle with the toes
 *              toward the front). Pointed toes = the shin direction itself.
 *    Foot geometry, with u = dir(toe) and n = dir(toe - 90) (the sole side):
 *        toe tip = ankle + 15*u + 7*n;  heel = ankle - 5*u + 7*n.
 *        (Standing flat, toe 0: ankle at y 7, toe tip and heel on the floor.)
 *
 * 6. EXERCISE SPEC
 *    {
 *      frames: [ { at: 0..1, pose: POSE, label?: string, ease?: 'inOut'|'linear'|'in'|'out', key?: true }
 *                or { at, same: frameIndex, label?, ease?, key? } ],
 *          Sorted by "at"; the first is at 0. "same" reuses another frame's pose (index into this array as
 *          written; handy for holds). If the last frame's "at" is below 1 the loop closes by blending back
 *          to frame 0 over the remaining time; if it is exactly 1 it should be { at: 1, same: 0 }.
 *          "ease" shapes the blend ARRIVING at that frame (default 'inOut'; the closing blend uses frame
 *          0's ease). inOut = 3u^2 - 2u^3, in = u^2, out = u(2 - u), linear = u.
 *          "label" names the phase that STARTS at that frame ('Lower for 3 seconds'); it stays in force
 *          until a later frame has its own label (around the loop), so unlabelled in-between frames keep
 *          the current phase. Use label: '' to show nothing.
 *      duration: seconds for one loop at normal speed (default 4; lint warns outside 1.5..12)
 *      hold:     boolean, default false. True for isometric holds.
 *      props:    [ PROP ]
 *      focus:    any of 'arms','shoulders','chest','back','core','hips','legs','wrists' (the working
 *                parts; renderers highlight them)
 *      guides:   [ { type:'vline', x, y0, y1, label? } | { type:'hline', y, x0, x1, label? }
 *                | { type:'label', at:[x,y], text } | { type:'arrow', from:[x,y], to:[x,y] } ]
 *      view:     { x, y, w, h } optional explicit frame in figure units (x, y = bottom-left corner).
 *                Default: bounds(spec).
 *      flip:     boolean, default false. Mirror the finished drawing left-to-right (text stays readable).
 *      still:    0..1 loop position of the static thumbnail. Default: the "at" of the first frame with
 *                key: true, else 0.5.
 *    }
 *    PROP (the floor line at y = 0 is always drawn by renderers and is never listed). propBox() extents:
 *      { type:'bar', at:[x,y] }                            horizontal bar seen end-on, radius 2.5 around at
 *      { type:'wall', x, side:'left'|'right' }             vertical wall surface at x; "side" is the SOLID
 *                                                          side. Box: 8 thick on that side, y 0..240
 *      { type:'box', x, w, h }                             solid block on the floor, x..x+w, y 0..h
 *      { type:'chair', x, w, h, back:'left'|'right'|null } seat top at h over x..x+w; backrest on that side
 *                                                          rising 40 above the seat. Box: y 0..h (+40)
 *      { type:'table', x, w, h }                           table top at h over x..x+w, on legs. Box y 0..h
 *      { type:'parallettes', x, h }                        low handle seen end-on, centre (x, h), on a post.
 *                                                          Box: x-9..x+9, y 0..h+2.5
 *      { type:'mat', x, w }                                thin mat on the floor. Box: x..x+w, y 0..2.5
 *      { type:'doorframe', x }                             door-frame edge at x. Box: x-2.5..x+2.5, y 0..205
 *    The sizes above are CaliFigureCore.DIMS.
 *
 * 7. BLENDING between two frames (blend factor k = ease(u), u = linear progress through the segment)
 *    hip, torso, spine, head, shrug, reach and len blend linearly. IK targets blend linearly in space and
 *    "bend" is taken from the EARLIER frame. FK angles blend numerically with NO wrap-around, so keep
 *    angles continuous: to swing an arm forward and up write -90, 0, 90, not -90 then 270. The same goes
 *    for torso, head, hand and toe.
 *    Optional hand / toe angles: if no frame of the exercise gives one for that limb, the default is
 *    recomputed at every sample. If some frames give it, the missing ones are first filled with that
 *    frame's own default, expressed within 180 degrees of the neighbouring frame's value (frames after the
 *    first given one look at the frame before them, frames before it at the frame after them), and then
 *    blended numerically.
 *
 * 8. API
 *    VERSION  1
 *    BODY     segment lengths (section 2)            RANGE  { spine:[-1,1], shrug:[-6,8], reach:[-5,6], len:[0.35,1] }
 *    FOCUS    the eight focus names                  EASES  ['inOut','linear','in','out']
 *    LIMBS    ['armNear','armFar','legNear','legFar']
 *    PROPS    the prop type names                    DIMS   prop sizes used by propBox()
 *    LIMITS   { pad:14, floorY:-6, minSize:110, samples:96, missTol:1.5, floorTol:1.5, durMin:1.5, durMax:12 }
 *
 *    G  geometry helpers for pose authors (points are [x, y]; nothing is mutated)
 *      dir(deg) -> [x, y]          exact for multiples of 90
 *      add(p, q)  sub(p, q)  scale(p, k)  lerp(p, q, t)  mid(p, q)  dist(p, q)
 *      polar(from, deg, len)       point "len" away from "from" in direction deg
 *      angle(p, q)                 world angle of p-to-q, in (-180, 180]; 0 when p equals q
 *      rotate(p, deg, about?)      p turned counter-clockwise about "about" (default the origin)
 *      nearestAngle(deg, ref)      deg plus the multiple of 360 that puts it within 180 of ref
 *      chain(from, [[deg, len], ...]) -> [point, ...]   the point reached after EACH segment (from itself
 *                                  is not included):  var [knee, hip] = G.chain(ankle, [[90, 43], [90, 44]])
 *      foot(ankle, toeDeg) -> { toe, heel }             the foot geometry of section 5
 *      ankleFromToe(toeTip, toeDeg) -> ankle            where the ankle must be for the toe tip to be there
 *      ankleFromHeel(heel, toeDeg)  -> ankle
 *      ankleFlat(x) -> [x, 7]                           ankle of a foot standing flat on the floor
 *      shoulderFromHip(hip, torso, shrug?, reach?) -> shoulder      (section 4 formula)
 *      hipFromShoulder(shoulder, torso, shrug?, reach?) -> hip      (its inverse)
 *      quad(p0, ctrl, p1, t)       point on the quadratic curve (the torso curve is quad(hip, spineCtrl, chest, t))
 *      ik(root, to, L1, L2, bend) -> { mid, end, miss } the solver of section 5 (bend omitted = +1)
 *
 *    register(id, spec)            add or replace an exercise. The spec is deep-copied, so later changes
 *                                  to your objects do not leak in. Throws TypeError on a bad id / spec.
 *    registerAll({ id: spec, ... })    unregister(id)    clear()
 *    has(id) -> boolean            ids() -> sorted array of ids
 *    get(id) -> the NORMALISED spec or undefined. Normalised means: every default filled in, "same"
 *                                  resolved to real poses, arm/leg expanded to armNear/armFar/legNear/
 *                                  legFar, bend and len present on every limb, hand/toe filled per
 *                                  section 7, labels carried forward, and it is deep-frozen:
 *        { id, frames: [ { at, pose, label, ease, key, same? } ], duration, hold, props, focus, guides,
 *          view, flip, still }
 *        pose  = { hip, torso, spine, head, shrug, reach, armNear, armFar, legNear, legFar }
 *        limb  = { to:[x,y], bend, len, hand?|toe? }  or  { a, b, len, hand?|toe? }
 *        frames are sorted by at; label is always a string ('' = none); "same" (the index of the frame
 *        this one copies) is present only on frames written with same; view is the explicit view or
 *        bounds(); focus / props / guides contain only valid entries.
 *    normalise(spec) -> the same for a spec object that is not registered.
 *
 *    solve(pose) -> joints. Accepts a raw or a normalised pose. Every point is a fresh [x, y].
 *        { hip, chest, shoulder, neck (top of the neck), head (centre), crown (top of the head),
 *          spineCtrl (control point of the torso curve), front (unit vector F), torsoDeg,
 *          headDeg (world angle of the head direction), faceDeg (= headDeg - 90, where the face looks),
 *          armNear: { root, mid, end, tip, upperDeg, lowerDeg, handDeg, miss, len, mode, bend }, armFar,
 *          legNear: { root, mid, end, toe, heel, upperDeg, lowerDeg, toeDeg, miss, len, mode, bend }, legFar }
 *        root = shoulder / hip, mid = elbow / knee, end = grip point / ankle, tip = hand tip.
 *        upperDeg / lowerDeg: FK limbs return a and b exactly as given; IK limbs return atan2 angles in
 *        (-180, 180]. miss is 0 for FK. mode is 'ik' or 'fk'. bend is the side the middle joint is on
 *        (+1 / -1; for FK it is measured, 0 when the limb is straight).
 *        (crown, faceDeg, mode and bend are additions to the v1 contract.)
 *    sample(idOrSpec, t) -> { pose, joints, index, label, t, next, u }  or null for an unknown id.
 *        t is in loop units and may be any real number (wrapped into 0..1; non-finite counts as 0).
 *        pose = the blended normalised pose, joints = solve(pose), index = the frame the loop last
 *        passed (the segment it is in), label = that segment's phase label ('' if none), t = the wrapped
 *        position, next = the frame being approached, u = linear progress through the segment (0..1).
 *        Sampling exactly at a frame's "at" returns exactly that frame's pose.
 *    blend(poseA, poseB, k) -> normalised pose (section 7 rules; k is used as given, 0 = A, 1 = B)
 *    ease(name, u) -> eased u (unknown names act as 'inOut'; u is clamped to 0..1)
 *    frameTimes(idOrSpec) -> [at, ...]   ([] for an unknown id)
 *    bounds(idOrSpec) -> { x, y, w, h }  (null for an unknown id). The union of every joint (plus the head
 *        circle, hand tips, toes, heels and the bulge of the torso curve) over 96 evenly spaced samples
 *        of the loop and every frame's own pose, every prop box and every guide point, padded by 14
 *        units; the bottom is never above y = -6 so the floor line is inside; at least 110 x 110 (extra
 *        width is added equally left and right, extra height on top).
 *    propBox(prop) -> { x0, y0, x1, y1 } extents of a prop (section 6), or null if the prop is invalid.
 *        A wall's box is 240 high; renderers should draw walls to the top of their view if that is higher.
 *    lint(idOrSpec) -> [ { level: 'error'|'warn', msg } ]  errors first.   lintAll() -> { id: [...] }
 *        listing only ids that have findings.
 *        Errors:   unknown id; spec / frame / pose not an object; no frames; frames unsorted; first
 *                  frame not at 0; "at" outside 0..1; a frame with neither pose nor same; a "same" index
 *                  that does not exist or never reaches a pose; a pose without hip or torso; any
 *                  non-finite number; a limb with neither to nor a/b, or FK without both a and b; bend
 *                  not +1/-1; a limb switching between IK and FK across frames; unknown or malformed
 *                  prop / guide; bad duration / view / still.
 *        Warnings: IK target out of reach or too close by more than 1.5 ("frame 2 (at 0.5): armNear IK
 *                  target is out of reach by 3.42 ..."), also checked BETWEEN frames; any joint, hand
 *                  tip, toe, heel or the head more than 1.5 below the floor, at and between frames; bend
 *                  changing between consecutive frames (including last -> first) when that makes the
 *                  elbow / knee jump 1.5 units or more (a flip while the limb is straight is silent); an
 *                  angle turning more than 180 degrees in one segment; duration outside 1.5..12; unknown
 *                  focus name; spine / shrug / reach / len outside their ranges; a limb given in some
 *                  frames but not in others; two frames at the same "at"; a last frame at 1 that does not
 *                  match frame 0; unknown property names (with a "did you mean"), unknown ease.
 *    Robustness: solve(), sample(), bounds() and lint() never throw, whatever the spec contains. Broken
 *    input is replaced by something drawable (missing hip -> [0, 94], missing torso -> 90, unsorted
 *    frames are sorted, a limb that mixes modes has its FK frames converted to IK targets) and reported
 *    by lint. Treat a spec object as immutable once it has been passed to any function here: results
 *    are cached per object.
 *
 * 9. AUTHORING NOTES
 *    - Flat foot on the floor: the ankle is at y 7. Under a leaning shin (squat, lunge) the default toe
 *      follows the shin into the floor, so give the foot angle:  leg: { to: G.ankleFlat(0), toe: 0 }
 *    - On the balls of the feet (plank, push-up; head toward +x):
 *      leg: { to: G.ankleFromToe([x, 0], -90), toe: -90 }
 *    - A palm on the floor needs a hand angle, because the default hand continues the forearm into the
 *      floor:  arm: { to: [x, 0], hand: 0 }
 *    - Hanging from a bar at [bx, by] with straight arms and torso 90:
 *      hip = [bx, by - 62 - shrug - 52],  arm: { to: [bx, by] }
 *    - Use G.hipFromShoulder() to place the body from the hands: a straight-arm support has the shoulder
 *      62 from the grip.
 *    - Every pose file is one classic script:
 *        (function () {
 *          'use strict';
 *          var C = window.CaliFigureCore, G = C.G;
 *          var feet = { to: G.ankleFlat(0), toe: 0 };
 *          C.register('bodyweight-squat', {
 *            duration: 4, focus: ['legs', 'hips'],
 *            frames: [
 *              { at: 0, label: 'Sit back and down',
 *                pose: { hip: [0, 94], torso: 90, arm: { a: -90, b: -90 }, leg: feet } },
 *              { at: 0.45, label: 'Drive up', key: true,
 *                pose: { hip: [-24, 46], torso: 58, head: -24, arm: { a: -20, b: -5 }, leg: feet } },
 *              { at: 1, same: 0 }
 *            ]
 *          });
 *        })();
 *    - Then look at it and read the lint column:
 *        node tools/browser.js "D:/.../tools/contact-sheet.html?poses=js/poses/x.js&ids=bodyweight-squat&debug=1" --w 1400 --h 900 --full out.png
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------------------------------ constants
  var VERSION = 1;

  var BODY = Object.freeze({
    torso: 52, neck: 8, headR: 10.5,
    upperArm: 30, foreArm: 32, hand: 9,
    thigh: 44, shin: 43, foot: 15, heel: 5, ankleH: 7
  });
  var RANGE = Object.freeze({
    spine: Object.freeze([-1, 1]), shrug: Object.freeze([-6, 8]),
    reach: Object.freeze([-5, 6]), len: Object.freeze([0.35, 1])
  });
  var FOCUS = Object.freeze(['arms', 'shoulders', 'chest', 'back', 'core', 'hips', 'legs', 'wrists']);
  var EASES = Object.freeze(['inOut', 'linear', 'in', 'out']);
  var LIMBS = Object.freeze(['armNear', 'armFar', 'legNear', 'legFar']);
  var PROPS = Object.freeze(['bar', 'wall', 'box', 'chair', 'table', 'parallettes', 'mat', 'doorframe']);
  var GUIDES = Object.freeze(['vline', 'hline', 'label', 'arrow']);
  var DIMS = Object.freeze({
    barR: 2.5,        // radius of a bar / parallette handle seen end-on
    wallT: 8,         // drawn thickness of a wall, on its solid side
    wallH: 240,       // nominal wall height
    chairBack: 40,    // backrest height above the seat
    paraBase: 18,     // width of a parallette's foot on the floor
    matH: 2.5,        // mat thickness
    doorH: 205,       // door-frame height
    doorT: 5          // door-frame thickness, centred on x
  });
  var LIMITS = Object.freeze({
    pad: 14, floorY: -6, minSize: 110, samples: 96,
    missTol: 1.5, floorTol: 1.5, durMin: 1.5, durMax: 12
  });

  var STAND_HIP = BODY.ankleH + BODY.shin + BODY.thigh;   // 94
  var HEAD_OFF = BODY.neck + BODY.headR;                   // chest to head centre, 18.5
  var SPINE_BULGE = 10;                                    // control-point shift at spine = 1
  var IK_EPS = 0.01;

  var SPEC_KEYS = ['frames', 'duration', 'hold', 'props', 'focus', 'guides', 'view', 'flip', 'still'];
  var FRAME_KEYS = ['at', 'pose', 'same', 'label', 'ease', 'key'];
  var POSE_KEYS = ['hip', 'torso', 'spine', 'head', 'shrug', 'reach', 'arm', 'armNear', 'armFar', 'leg', 'legNear', 'legFar'];
  var ARM_KEYS = ['to', 'bend', 'a', 'b', 'len', 'hand'];
  var LEG_KEYS = ['to', 'bend', 'a', 'b', 'len', 'toe'];
  var PROP_KEYS = {
    bar: ['type', 'at'], wall: ['type', 'x', 'side'], box: ['type', 'x', 'w', 'h'],
    chair: ['type', 'x', 'w', 'h', 'back'], table: ['type', 'x', 'w', 'h'],
    parallettes: ['type', 'x', 'h'], mat: ['type', 'x', 'w'], doorframe: ['type', 'x']
  };
  var GUIDE_KEYS = {
    vline: ['type', 'x', 'y0', 'y1', 'label'], hline: ['type', 'y', 'x0', 'x1', 'label'],
    label: ['type', 'at', 'text'], arrow: ['type', 'from', 'to']
  };

  // ------------------------------------------------------------------------------------- small utilities
  var hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var isNum = function (v) { return typeof v === 'number' && isFinite(v); };
  var isInt = function (v) { return isNum(v) && Math.floor(v) === v; };
  var isObj = function (v) { return v !== null && typeof v === 'object' && !Array.isArray(v); };
  var isPoint = function (v) { return Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1]); };
  var num = function (v, d) { return isNum(v) ? v : d; };
  var clamp = function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };
  var mix = function (a, b, k) { return k === 0 ? a : (k === 1 ? b : a + (b - a) * k); };
  var kindOf = function (limbName) { return limbName.charAt(0) === 'a' ? 'arm' : 'leg'; };

  function deepFreeze(o) {
    if (o !== null && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      var keys = Object.keys(o);
      for (var i = 0; i < keys.length; i++) deepFreeze(o[keys[i]]);
    }
    return o;
  }

  function deepCopy(v, seen) {
    if (v === null || typeof v !== 'object') return v;
    seen = seen || new Map();
    if (seen.has(v)) return seen.get(v);
    var out, k;
    if (Array.isArray(v)) {
      out = [];
      seen.set(v, out);
      for (k = 0; k < v.length; k++) out.push(deepCopy(v[k], seen));
      return out;
    }
    out = {};
    seen.set(v, out);
    for (k in v) if (hasOwn(v, k)) out[k] = deepCopy(v[k], seen);
    return out;
  }

  // -------------------------------------------------------------------------------------------- geometry
  function dir(deg) {
    var q = deg % 360;
    if (q < 0) q += 360;
    if (q === 0) return [1, 0];
    if (q === 90) return [0, 1];
    if (q === 180) return [-1, 0];
    if (q === 270) return [0, -1];
    var r = deg * Math.PI / 180;
    return [Math.cos(r), Math.sin(r)];
  }
  function add(p, q) { return [p[0] + q[0], p[1] + q[1]]; }
  function sub(p, q) { return [p[0] - q[0], p[1] - q[1]]; }
  function scale(p, k) { return [p[0] * k, p[1] * k]; }
  function polar(from, deg, len) { var d = dir(deg); return [from[0] + len * d[0], from[1] + len * d[1]]; }
  function dist(p, q) { return Math.hypot(q[0] - p[0], q[1] - p[1]); }
  function angle(p, q) {
    var dx = q[0] - p[0], dy = q[1] - p[1];
    if (dy === 0) return dx < 0 ? 180 : 0;
    if (dx === 0) return dy > 0 ? 90 : -90;
    return Math.atan2(dy, dx) * 180 / Math.PI;
  }
  function lerp(p, q, t) { return [mix(p[0], q[0], t), mix(p[1], q[1], t)]; }
  function mid(p, q) { return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; }
  function rotate(p, deg, about) {
    var o = about || [0, 0], d = dir(deg), x = p[0] - o[0], y = p[1] - o[1];
    return [o[0] + x * d[0] - y * d[1], o[1] + x * d[1] + y * d[0]];
  }
  function nearestAngle(deg, ref) { return deg + 360 * Math.round((ref - deg) / 360); }
  function chain(from, segs) {
    var out = [], p = [from[0], from[1]];
    for (var i = 0; i < segs.length; i++) { p = polar(p, segs[i][0], segs[i][1]); out.push(p); }
    return out;
  }
  function foot(ankle, toeDeg) {
    var u = dir(toeDeg), n = dir(toeDeg - 90);
    return {
      toe: [ankle[0] + BODY.foot * u[0] + BODY.ankleH * n[0], ankle[1] + BODY.foot * u[1] + BODY.ankleH * n[1]],
      heel: [ankle[0] - BODY.heel * u[0] + BODY.ankleH * n[0], ankle[1] - BODY.heel * u[1] + BODY.ankleH * n[1]]
    };
  }
  function ankleFromToe(toeTip, toeDeg) {
    var u = dir(toeDeg), n = dir(toeDeg - 90);
    return [toeTip[0] - BODY.foot * u[0] - BODY.ankleH * n[0], toeTip[1] - BODY.foot * u[1] - BODY.ankleH * n[1]];
  }
  function ankleFromHeel(heel, toeDeg) {
    var u = dir(toeDeg), n = dir(toeDeg - 90);
    return [heel[0] + BODY.heel * u[0] - BODY.ankleH * n[0], heel[1] + BODY.heel * u[1] - BODY.ankleH * n[1]];
  }
  function ankleFlat(x) { return [x, BODY.ankleH]; }
  function shoulderFromHip(hip, torso, shrug, reach) {
    var T = dir(torso), F = dir(torso - 90), s = BODY.torso + (shrug || 0), r = reach || 0;
    return [hip[0] + s * T[0] + r * F[0], hip[1] + s * T[1] + r * F[1]];
  }
  function hipFromShoulder(shoulder, torso, shrug, reach) {
    var T = dir(torso), F = dir(torso - 90), s = BODY.torso + (shrug || 0), r = reach || 0;
    return [shoulder[0] - s * T[0] - r * F[0], shoulder[1] - s * T[1] - r * F[1]];
  }
  function quad(p0, c, p1, t) {
    var a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, d = t * t;
    return [a * p0[0] + b * c[0] + d * p1[0], a * p0[1] + b * c[1] + d * p1[1]];
  }
  // Two-segment inverse kinematics, exactly as specified in section 5 of the header.
  function ik(root, to, L1, L2, bend) {
    var vx = to[0] - root[0], vy = to[1] - root[1];
    var len = Math.sqrt(vx * vx + vy * vy);
    var lo = Math.abs(L1 - L2) + IK_EPS, hi = L1 + L2 - IK_EPS;
    var d = len < lo ? lo : (len > hi ? hi : len);
    var a = len > 1e-9 ? Math.atan2(vy, vx) : 0;
    var c = (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d);
    var A = Math.acos(c < -1 ? -1 : (c > 1 ? 1 : c));
    if (!(A === A)) A = 0;                       // degenerate segment lengths
    var m = a + (bend < 0 ? -A : A);
    return {
      mid: [root[0] + L1 * Math.cos(m), root[1] + L1 * Math.sin(m)],
      end: d === len ? [to[0], to[1]] : [root[0] + d * Math.cos(a), root[1] + d * Math.sin(a)],
      miss: Math.abs(len - d)
    };
  }
  // Which side of root->end the middle joint is on: +1 counter-clockwise, -1 clockwise, 0 straight.
  function sideOf(root, midPt, end) {
    var vx = end[0] - root[0], vy = end[1] - root[1], mx = midPt[0] - root[0], my = midPt[1] - root[1];
    var cross = vx * my - vy * mx;
    var tol = 1e-9 * (Math.abs(vx * my) + Math.abs(vy * mx) + 1);
    return cross > tol ? 1 : (cross < -tol ? -1 : 0);
  }

  var G = Object.freeze({
    dir: dir, add: add, sub: sub, scale: scale, polar: polar, dist: dist, angle: angle, lerp: lerp, mid: mid,
    rotate: rotate, nearestAngle: nearestAngle, chain: chain, foot: foot,
    ankleFromToe: ankleFromToe, ankleFromHeel: ankleFromHeel, ankleFlat: ankleFlat,
    shoulderFromHip: shoulderFromHip, hipFromShoulder: hipFromShoulder, quad: quad,
    ik: function (root, to, L1, L2, bend) { return ik(root, to, L1, L2, bend === undefined ? 1 : bend); }
  });

  // ---------------------------------------------------------------------------------------------- easing
  var EASE = {
    linear: function (u) { return u; },
    inOut: function (u) { return u * u * (3 - 2 * u); },
    'in': function (u) { return u * u; },
    out: function (u) { return u * (2 - u); }
  };
  function easeFn(name) { return (typeof name === 'string' && hasOwn(EASE, name)) ? EASE[name] : EASE.inOut; }
  function ease(name, u) { return easeFn(name)(clamp(num(u, 0), 0, 1)); }

  // ------------------------------------------------------------------------------------ pose normalising
  function bendOf(v, kind) {
    if (v === 1 || v === -1) return v;
    if (isNum(v) && v !== 0) return v < 0 ? -1 : 1;
    return kind === 'arm' ? -1 : 1;
  }

  function normLimb(raw, kind, torso) {
    var L = isObj(raw) ? raw : null, out;
    if (L && isPoint(L.to)) out = { to: [L.to[0], L.to[1]], bend: bendOf(L.bend, kind) };
    else if (L && isNum(L.a)) out = { a: L.a, b: isNum(L.b) ? L.b : L.a };
    else if (L && isNum(L.b)) out = { a: L.b, b: L.b };
    else out = { a: torso + 180, b: torso + 180 };
    out.len = clamp(num(L ? L.len : undefined, 1), RANGE.len[0], RANGE.len[1]);
    var extra = kind === 'arm' ? 'hand' : 'toe';
    if (L && isNum(L[extra])) out[extra] = L[extra];
    return out;
  }

  // Raw or normalised pose in, normalised pose out (always a fresh object).
  function normPose(raw) {
    var p = isObj(raw) ? raw : {};
    var torso = num(p.torso, 90);
    return {
      hip: isPoint(p.hip) ? [p.hip[0], p.hip[1]] : [0, STAND_HIP],
      torso: torso,
      spine: clamp(num(p.spine, 0), RANGE.spine[0], RANGE.spine[1]),
      head: num(p.head, 0),
      shrug: clamp(num(p.shrug, 0), RANGE.shrug[0], RANGE.shrug[1]),
      reach: clamp(num(p.reach, 0), RANGE.reach[0], RANGE.reach[1]),
      armNear: normLimb(p.armNear !== undefined ? p.armNear : p.arm, 'arm', torso),
      armFar: normLimb(p.armFar !== undefined ? p.armFar : p.arm, 'arm', torso),
      legNear: normLimb(p.legNear !== undefined ? p.legNear : p.leg, 'leg', torso),
      legFar: normLimb(p.legFar !== undefined ? p.legFar : p.leg, 'leg', torso)
    };
  }

  // ----------------------------------------------------------------------------------------------- solve
  function solveLimb(L, kind, rootPt) {
    var arm = kind === 'arm';
    var L1 = (arm ? BODY.upperArm : BODY.thigh) * L.len;
    var L2 = (arm ? BODY.foreArm : BODY.shin) * L.len;
    var root = [rootPt[0], rootPt[1]];
    var midPt, end, miss, upperDeg, lowerDeg, mode, bend;
    if (L.to) {
      var r = ik(root, L.to, L1, L2, L.bend);
      midPt = r.mid; end = r.end; miss = r.miss;
      upperDeg = angle(root, midPt); lowerDeg = angle(midPt, end);
      mode = 'ik'; bend = L.bend;
    } else {
      var da = dir(L.a), db = dir(L.b);
      midPt = [root[0] + L1 * da[0], root[1] + L1 * da[1]];
      end = [midPt[0] + L2 * db[0], midPt[1] + L2 * db[1]];
      miss = 0; upperDeg = L.a; lowerDeg = L.b;
      mode = 'fk'; bend = sideOf(root, midPt, end);
    }
    if (arm) {
      var hd = isNum(L.hand) ? L.hand : lowerDeg, hu = dir(hd);
      return {
        root: root, mid: midPt, end: end, tip: [end[0] + BODY.hand * hu[0], end[1] + BODY.hand * hu[1]],
        upperDeg: upperDeg, lowerDeg: lowerDeg, handDeg: hd, miss: miss, len: L.len, mode: mode, bend: bend
      };
    }
    var td = isNum(L.toe) ? L.toe : lowerDeg + 90, f = foot(end, td);
    return {
      root: root, mid: midPt, end: end, toe: f.toe, heel: f.heel,
      upperDeg: upperDeg, lowerDeg: lowerDeg, toeDeg: td, miss: miss, len: L.len, mode: mode, bend: bend
    };
  }

  function solveNorm(P) {
    var T = dir(P.torso), F = dir(P.torso - 90);
    var hip = [P.hip[0], P.hip[1]];
    var chest = [hip[0] + BODY.torso * T[0], hip[1] + BODY.torso * T[1]];
    var shoulder = [chest[0] + P.shrug * T[0] + P.reach * F[0], chest[1] + P.shrug * T[1] + P.reach * F[1]];
    var headDeg = P.torso - P.head, H = dir(headDeg), k = P.spine * SPINE_BULGE;
    return {
      hip: hip,
      chest: chest,
      shoulder: shoulder,
      neck: [chest[0] + BODY.neck * H[0], chest[1] + BODY.neck * H[1]],
      head: [chest[0] + HEAD_OFF * H[0], chest[1] + HEAD_OFF * H[1]],
      crown: [chest[0] + (HEAD_OFF + BODY.headR) * H[0], chest[1] + (HEAD_OFF + BODY.headR) * H[1]],
      spineCtrl: [(hip[0] + chest[0]) / 2 - k * F[0], (hip[1] + chest[1]) / 2 - k * F[1]],
      front: F,
      torsoDeg: P.torso,
      headDeg: headDeg,
      faceDeg: headDeg - 90,
      armNear: solveLimb(P.armNear, 'arm', shoulder),
      armFar: solveLimb(P.armFar, 'arm', shoulder),
      legNear: solveLimb(P.legNear, 'leg', hip),
      legFar: solveLimb(P.legFar, 'leg', hip)
    };
  }

  function solve(pose) { return solveNorm(normPose(pose)); }

  // Every point bounds() and lint() look at, in a fixed order.
  function jointPoints(J) {
    var r = BODY.headR;
    var pts = [J.hip, J.chest, J.shoulder, J.neck, quad(J.hip, J.spineCtrl, J.chest, 0.5),
      [J.head[0] - r, J.head[1] - r], [J.head[0] + r, J.head[1] + r]];
    for (var i = 0; i < LIMBS.length; i++) {
      var L = J[LIMBS[i]];
      pts.push(L.root, L.mid, L.end);
      if (L.tip) pts.push(L.tip); else pts.push(L.toe, L.heel);
    }
    return pts;
  }

  // -------------------------------------------------------------------------------------------- blending
  function cloneLimb(L) {
    var o = L.to ? { to: [L.to[0], L.to[1]], bend: L.bend } : { a: L.a, b: L.b };
    o.len = L.len;
    if (isNum(L.hand)) o.hand = L.hand;
    if (isNum(L.toe)) o.toe = L.toe;
    return o;
  }
  function clonePose(P) {
    return {
      hip: [P.hip[0], P.hip[1]], torso: P.torso, spine: P.spine, head: P.head, shrug: P.shrug, reach: P.reach,
      armNear: cloneLimb(P.armNear), armFar: cloneLimb(P.armFar),
      legNear: cloneLimb(P.legNear), legFar: cloneLimb(P.legFar)
    };
  }
  // FK limb of a normalised pose rewritten as an IK target that draws the same limb.
  function fkToIk(P, name) {
    var L = solveNorm(P)[name], old = P[name], kind = kindOf(name);
    var o = { to: [L.end[0], L.end[1]], bend: L.bend || (kind === 'arm' ? -1 : 1), len: old.len };
    if (isNum(old.hand)) o.hand = old.hand;
    if (isNum(old.toe)) o.toe = old.toe;
    return o;
  }
  function blendLimb(A, B, k, kind) {
    var o;
    if (A.to && B.to) o = { to: [mix(A.to[0], B.to[0], k), mix(A.to[1], B.to[1], k)], bend: A.bend };
    else o = { a: mix(A.a, B.a, k), b: mix(A.b, B.b, k) };
    o.len = mix(A.len, B.len, k);
    var extra = kind === 'arm' ? 'hand' : 'toe';
    if (isNum(A[extra]) && isNum(B[extra])) o[extra] = mix(A[extra], B[extra], k);
    return o;
  }
  // A and B are normalised poses whose limbs use matching modes.
  function blendPose(A, B, k) {
    return {
      hip: [mix(A.hip[0], B.hip[0], k), mix(A.hip[1], B.hip[1], k)],
      torso: mix(A.torso, B.torso, k),
      spine: mix(A.spine, B.spine, k),
      head: mix(A.head, B.head, k),
      shrug: mix(A.shrug, B.shrug, k),
      reach: mix(A.reach, B.reach, k),
      armNear: blendLimb(A.armNear, B.armNear, k, 'arm'),
      armFar: blendLimb(A.armFar, B.armFar, k, 'arm'),
      legNear: blendLimb(A.legNear, B.legNear, k, 'leg'),
      legFar: blendLimb(A.legFar, B.legFar, k, 'leg')
    };
  }
  function blend(poseA, poseB, k) {
    var A = normPose(poseA), B = normPose(poseB);
    for (var i = 0; i < LIMBS.length; i++) {
      var n = LIMBS[i];
      if (!!A[n].to !== !!B[n].to) { if (A[n].to) B[n] = fkToIk(B, n); else A[n] = fkToIk(A, n); }
    }
    return blendPose(A, B, num(k, 0));
  }

  // ---------------------------------------------------------------------------------------- props, guides
  function box(xa, ya, xb, yb) {
    return { x0: Math.min(xa, xb), y0: Math.min(ya, yb), x1: Math.max(xa, xb), y1: Math.max(ya, yb) };
  }
  function propBox(p) {
    if (!isObj(p)) return null;
    switch (p.type) {
      case 'bar':
        return isPoint(p.at) ? box(p.at[0] - DIMS.barR, p.at[1] - DIMS.barR, p.at[0] + DIMS.barR, p.at[1] + DIMS.barR) : null;
      case 'wall':
        return isNum(p.x) ? box(p.x, 0, p.side === 'left' ? p.x - DIMS.wallT : p.x + DIMS.wallT, DIMS.wallH) : null;
      case 'box':
      case 'table':
        return isNum(p.x) && isNum(p.w) && isNum(p.h) ? box(p.x, 0, p.x + p.w, p.h) : null;
      case 'chair':
        return isNum(p.x) && isNum(p.w) && isNum(p.h)
          ? box(p.x, 0, p.x + p.w, p.h + (p.back === 'left' || p.back === 'right' ? DIMS.chairBack : 0)) : null;
      case 'parallettes':
        return isNum(p.x) && isNum(p.h) ? box(p.x - DIMS.paraBase / 2, 0, p.x + DIMS.paraBase / 2, p.h + DIMS.barR) : null;
      case 'mat':
        return isNum(p.x) && isNum(p.w) ? box(p.x, 0, p.x + p.w, DIMS.matH) : null;
      case 'doorframe':
        return isNum(p.x) ? box(p.x - DIMS.doorT / 2, 0, p.x + DIMS.doorT / 2, DIMS.doorH) : null;
      default:
        return null;
    }
  }
  function normProps(list) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!propBox(p)) continue;
      switch (p.type) {
        case 'bar': out.push({ type: 'bar', at: [p.at[0], p.at[1]] }); break;
        case 'wall': out.push({ type: 'wall', x: p.x, side: p.side === 'left' ? 'left' : 'right' }); break;
        case 'box': out.push({ type: 'box', x: p.x, w: p.w, h: p.h }); break;
        case 'table': out.push({ type: 'table', x: p.x, w: p.w, h: p.h }); break;
        case 'chair': out.push({ type: 'chair', x: p.x, w: p.w, h: p.h, back: p.back === 'left' || p.back === 'right' ? p.back : null }); break;
        case 'parallettes': out.push({ type: 'parallettes', x: p.x, h: p.h }); break;
        case 'mat': out.push({ type: 'mat', x: p.x, w: p.w }); break;
        case 'doorframe': out.push({ type: 'doorframe', x: p.x }); break;
      }
    }
    return out;
  }
  function guidePoints(g) {
    if (!isObj(g)) return null;
    switch (g.type) {
      case 'vline': return isNum(g.x) && isNum(g.y0) && isNum(g.y1) ? [[g.x, g.y0], [g.x, g.y1]] : null;
      case 'hline': return isNum(g.y) && isNum(g.x0) && isNum(g.x1) ? [[g.x0, g.y], [g.x1, g.y]] : null;
      case 'label': return isPoint(g.at) && typeof g.text === 'string' ? [[g.at[0], g.at[1]]] : null;
      case 'arrow': return isPoint(g.from) && isPoint(g.to) ? [[g.from[0], g.from[1]], [g.to[0], g.to[1]]] : null;
      default: return null;
    }
  }
  function normGuides(list) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length; i++) {
      var g = list[i], o;
      if (!guidePoints(g)) continue;
      switch (g.type) {
        case 'vline': o = { type: 'vline', x: g.x, y0: g.y0, y1: g.y1 }; if (typeof g.label === 'string') o.label = g.label; break;
        case 'hline': o = { type: 'hline', y: g.y, x0: g.x0, x1: g.x1 }; if (typeof g.label === 'string') o.label = g.label; break;
        case 'label': o = { type: 'label', at: [g.at[0], g.at[1]], text: g.text }; break;
        default: o = { type: 'arrow', from: [g.from[0], g.from[1]], to: [g.to[0], g.to[1]] };
      }
      out.push(o);
    }
    return out;
  }
  function normFocus(v) {
    var list = typeof v === 'string' ? [v] : (Array.isArray(v) ? v : []), out = [];
    for (var i = 0; i < list.length; i++) if (FOCUS.indexOf(list[i]) >= 0 && out.indexOf(list[i]) < 0) out.push(list[i]);
    return out;
  }
  function validView(v) {
    return isObj(v) && isNum(v.x) && isNum(v.y) && isNum(v.w) && isNum(v.h) && v.w > 0 && v.h > 0;
  }

  // -------------------------------------------------------------------------------- exercise normalising
  // Index of the frame whose pose frame i shows ("same" chains followed), or -1 if there is none.
  function ownerOf(rf, i) {
    var j = i;
    for (var step = 0; step <= rf.length; step++) {
      var f = rf[j];
      if (!isObj(f)) return -1;
      if (isObj(f.pose)) return j;
      if (isInt(f.same) && f.same >= 0 && f.same < rf.length && f.same !== j) j = f.same; else return -1;
    }
    return -1;
  }

  var normalised = new WeakSet();   // every normalised spec
  var rawOf = new WeakMap();        // normalised spec -> the raw spec it was built from
  var specCache = new WeakMap();    // raw spec object -> normalised spec
  var boundsCache = new WeakMap();  // normalised spec -> its bounds
  var registry = new Map();         // id -> { raw, norm }

  function buildSpec(raw, id) {
    var S = isObj(raw) ? raw : {};
    var rf = Array.isArray(S.frames) ? S.frames : [];
    var n = rf.length, i, j;

    // 1. One normalised pose per frame, "same" resolved.
    var owner = [], poses = [];
    for (i = 0; i < n; i++) owner.push(ownerOf(rf, i));
    for (i = 0; i < n; i++) poses.push(owner[i] === i ? normPose(rf[i].pose) : null);
    for (i = 0; i < n; i++) if (owner[i] !== i && owner[i] >= 0) poses[i] = clonePose(poses[owner[i]]);
    for (i = 0; i < n; i++) {
      if (poses[i]) continue;                       // unresolvable frame: borrow a neighbour's pose
      for (j = i - 1; j >= 0 && !poses[i]; j--) if (poses[j]) { poses[i] = clonePose(poses[j]); owner[i] = owner[j]; }
      for (j = i + 1; j < n && !poses[i]; j++) if (poses[j]) { poses[i] = clonePose(poses[j]); owner[i] = owner[j]; }
      if (!poses[i]) { poses[i] = normPose(null); owner[i] = i; }
    }

    // 2. Frame records, sorted by time.
    var recs = [], prevAt = 0;
    for (i = 0; i < n; i++) {
      var f = isObj(rf[i]) ? rf[i] : {};
      var at = isNum(f.at) ? clamp(f.at, 0, 1) : prevAt;
      prevAt = at;
      recs.push({
        at: at, pose: poses[i],
        rawLabel: typeof f.label === 'string' ? f.label : (isNum(f.label) ? String(f.label) : null),
        ease: EASES.indexOf(f.ease) >= 0 ? f.ease : 'inOut',
        key: f.key === true, i: i, owner: owner[i]
      });
    }
    if (!n) recs.push({ at: 0, pose: normPose(null), rawLabel: null, ease: 'inOut', key: false, i: 0, owner: 0 });
    recs.sort(function (a, b) { return (a.at - b.at) || (a.i - b.i); });
    n = recs.length;

    // 3. A limb must use one mode in every frame; if it does not, turn its FK frames into IK targets.
    LIMBS.forEach(function (name) {
      var nIk = 0;
      for (i = 0; i < n; i++) if (recs[i].pose[name].to) nIk++;
      if (nIk === 0 || nIk === n) return;
      for (i = 0; i < n; i++) if (!recs[i].pose[name].to) recs[i].pose[name] = fkToIk(recs[i].pose, name);
    });

    // 4. hand / toe: given by no frame -> left out (recomputed per sample); given by some -> fill the rest.
    LIMBS.forEach(function (name) {
      var key = kindOf(name) === 'arm' ? 'hand' : 'toe', first = -1;
      for (i = 0; i < n && first < 0; i++) if (isNum(recs[i].pose[name][key])) first = i;
      if (first < 0) return;
      var own = function (k) {
        var L = solveNorm(recs[k].pose)[name];
        return key === 'hand' ? L.handDeg : L.toeDeg;       // not given here, so this is the frame's default
      };
      for (i = first + 1; i < n; i++) {
        if (!isNum(recs[i].pose[name][key])) recs[i].pose[name][key] = nearestAngle(own(i), recs[i - 1].pose[name][key]);
      }
      for (i = first - 1; i >= 0; i--) {
        if (!isNum(recs[i].pose[name][key])) recs[i].pose[name][key] = nearestAngle(own(i), recs[i + 1].pose[name][key]);
      }
    });

    // 5. Labels: a label stays in force until a later frame brings its own (around the loop).
    var cur = '';
    for (i = n - 1; i >= 0; i--) if (recs[i].rawLabel !== null) { cur = recs[i].rawLabel; break; }
    var frames = [], pos = {};
    for (i = 0; i < n; i++) pos[recs[i].i] = i;
    for (i = 0; i < n; i++) {
      if (recs[i].rawLabel !== null) cur = recs[i].rawLabel;
      var fr = { at: recs[i].at, pose: recs[i].pose, label: cur, ease: recs[i].ease, key: recs[i].key };
      if (recs[i].owner >= 0 && recs[i].owner !== recs[i].i) fr.same = pos[recs[i].owner];
      frames.push(fr);
    }

    // 6. Everything else.
    var still = 0.5;
    if (isNum(S.still)) still = clamp(S.still, 0, 1);
    else for (i = 0; i < n; i++) if (frames[i].key) { still = frames[i].at; break; }
    var N = {
      id: typeof id === 'string' ? id : undefined,
      frames: frames,
      duration: isNum(S.duration) && S.duration > 0 ? S.duration : 4,
      hold: S.hold === true,
      props: normProps(S.props),
      focus: normFocus(S.focus),
      guides: normGuides(S.guides),
      view: null,
      flip: S.flip === true,
      still: still
    };
    var fit = computeBounds(N);
    N.view = validView(S.view) ? { x: S.view.x, y: S.view.y, w: S.view.w, h: S.view.h } : fit;
    deepFreeze(N);
    boundsCache.set(N, fit);
    normalised.add(N);
    rawOf.set(N, raw);
    return N;
  }

  function resolve(ref) {
    if (typeof ref === 'string') {
      var e = registry.get(ref);
      if (!e) return null;
      if (!e.norm) e.norm = buildSpec(e.raw, ref);
      return e.norm;
    }
    if (!isObj(ref)) return null;
    if (normalised.has(ref)) return ref;
    var c = specCache.get(ref);
    if (!c) { c = buildSpec(ref); specCache.set(ref, c); }
    return c;
  }

  // ---------------------------------------------------------------------------------------------- registry
  function register(id, spec) {
    if (typeof id !== 'string' || !id) throw new TypeError('CaliFigureCore.register(id, spec): id must be a non-empty string');
    if (!isObj(spec)) throw new TypeError('CaliFigureCore.register("' + id + '", spec): spec must be an object');
    registry.set(id, { raw: deepCopy(spec), norm: null });
  }
  function registerAll(map) {
    if (!isObj(map)) throw new TypeError('CaliFigureCore.registerAll(map): map must be an object of { id: spec }');
    Object.keys(map).forEach(function (id) { register(id, map[id]); });
  }
  function unregister(id) { return registry.delete(id); }
  function clear() { registry.clear(); }
  function has(id) { return registry.has(id); }
  function ids() { return Array.from(registry.keys()).sort(); }
  function get(id) { return (typeof id === 'string' && resolve(id)) || undefined; }
  function normalise(spec) { return (isObj(spec) && resolve(spec)) || undefined; }

  // ---------------------------------------------------------------------------------------------- sampling
  // Where loop position t falls: i = frame last passed, j = frame being approached, u = linear progress.
  function locate(frames, t) {
    var n = frames.length;
    var w = isNum(t) ? t - Math.floor(t) : 0;
    if (!(w >= 0 && w < 1)) w = 0;
    if (n === 1) return { t: w, i: 0, j: 0, u: 0 };
    var first = frames[0].at, last = frames[n - 1].at, span;
    if (w < first) {                                   // before the first frame: still in the closing blend
      span = first + 1 - last;
      return { t: w, i: n - 1, j: 0, u: span > 0 ? (w + 1 - last) / span : 0 };
    }
    var i = 0;
    for (var k = 1; k < n; k++) { if (frames[k].at <= w) i = k; else break; }
    if (i === n - 1) {                                 // after the last frame: blending back to frame 0
      span = first + 1 - last;
      return { t: w, i: i, j: 0, u: span > 0 ? (w - last) / span : 0 };
    }
    span = frames[i + 1].at - frames[i].at;
    return { t: w, i: i, j: i + 1, u: span > 0 ? (w - frames[i].at) / span : 0 };
  }
  function poseAt(N, loc) {
    var A = N.frames[loc.i].pose;
    if (loc.u === 0) return clonePose(A);
    return blendPose(A, N.frames[loc.j].pose, EASE[N.frames[loc.j].ease](loc.u));
  }
  function sample(ref, t) {
    var N = resolve(ref);
    if (!N) return null;
    var loc = locate(N.frames, t), pose = poseAt(N, loc);
    return { pose: pose, joints: solveNorm(pose), index: loc.i, label: N.frames[loc.i].label, t: loc.t, next: loc.j, u: loc.u };
  }
  function frameTimes(ref) {
    var N = resolve(ref);
    return N ? N.frames.map(function (f) { return f.at; }) : [];
  }

  // ------------------------------------------------------------------------------------------------ bounds
  function computeBounds(N) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, i, k;
    var take = function (p) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    };
    var takeJoints = function (J) { var pts = jointPoints(J); for (var q = 0; q < pts.length; q++) take(pts[q]); };
    for (i = 0; i < LIMITS.samples; i++) takeJoints(solveNorm(poseAt(N, locate(N.frames, i / LIMITS.samples))));
    for (i = 0; i < N.frames.length; i++) takeJoints(solveNorm(N.frames[i].pose));
    for (i = 0; i < N.props.length; i++) {
      var b = propBox(N.props[i]);
      if (b) { take([b.x0, b.y0]); take([b.x1, b.y1]); }
    }
    for (i = 0; i < N.guides.length; i++) {
      var gp = guidePoints(N.guides[i]);
      if (gp) for (k = 0; k < gp.length; k++) take(gp[k]);
    }
    x0 -= LIMITS.pad; y0 -= LIMITS.pad; x1 += LIMITS.pad; y1 += LIMITS.pad;
    if (y0 > LIMITS.floorY) y0 = LIMITS.floorY;
    var w = x1 - x0, h = y1 - y0;
    if (w < LIMITS.minSize) { x0 -= (LIMITS.minSize - w) / 2; w = LIMITS.minSize; }
    if (h < LIMITS.minSize) h = LIMITS.minSize;
    return { x: x0, y: y0, w: w, h: h };
  }
  function bounds(ref) {
    var N = resolve(ref);
    if (!N) return null;
    var b = boundsCache.get(N);
    return { x: b.x, y: b.y, w: b.w, h: b.h };
  }

  // -------------------------------------------------------------------------------------------------- lint
  function fmt(v) {
    if (!isNum(v)) return String(v);
    var r = Math.round(v * 100) / 100;
    return String(r === 0 ? 0 : r);
  }
  function fmtPt(p) { return '[' + fmt(p[0]) + ', ' + fmt(p[1]) + ']'; }
  function show(v) {
    if (typeof v === 'string') return '"' + v + '"';
    if (typeof v === 'number') return String(v);
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    if (Array.isArray(v)) return '[' + v.map(show).join(', ') + ']';
    if (typeof v === 'object') return 'an object';
    return String(v);
  }
  function editDistance(a, b) {
    var prev = [], cur, i, j;
    for (j = 0; j <= b.length; j++) prev.push(j);
    for (i = 1; i <= a.length; i++) {
      cur = [i];
      for (j = 1; j <= b.length; j++) {
        cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)));
      }
      prev = cur;
    }
    return prev[b.length];
  }
  function suggest(key, known) {
    var k = String(key).toLowerCase(), best = null, bestD = 99;
    var max = k.length <= 3 ? 1 : 2;
    for (var i = 0; i < known.length; i++) {
      var d = editDistance(k, known[i].toLowerCase());
      if (d < bestD) { bestD = d; best = known[i]; }
    }
    return bestD <= max ? best : null;
  }

  function lint(ref) {
    var out = [];
    var err = function (msg) { out.push({ level: 'error', msg: msg }); };
    var warn = function (msg) { out.push({ level: 'warn', msg: msg }); };
    var finish = function () {
      return out.filter(function (f) { return f.level === 'error'; }).concat(out.filter(function (f) { return f.level !== 'error'; }));
    };

    var raw;
    if (typeof ref === 'string') {
      if (!registry.has(ref)) { err('unknown exercise id "' + ref + '"'); return out; }
      raw = registry.get(ref).raw;
    } else {
      raw = isObj(ref) && normalised.has(ref) ? rawOf.get(ref) : ref;
    }
    if (!isObj(raw)) { err('spec is not an object'); return out; }

    var unknownKeys = function (obj, known, where) {
      Object.keys(obj).forEach(function (k) {
        if (known.indexOf(k) >= 0 || k.charAt(0) === '_') return;
        var s = suggest(k, known);
        warn(where + ': unknown property "' + k + '" is ignored' + (s ? ' (did you mean "' + s + '"?)' : ''));
      });
    };
    var finite = function (v, where) {
      if (isNum(v)) return true;
      err(where + ' is not a finite number (got ' + show(v) + ')');
      return false;
    };
    var inRange = function (v, name, where) {
      var r = RANGE[name];
      if (v < r[0] || v > r[1]) warn(where + ' = ' + fmt(v) + ' is outside ' + r[0] + '..' + r[1] + ' (it is clamped)');
    };

    // ---- structure: limbs, poses, frames
    var lintLimb = function (L, kind, where) {
      if (!isObj(L)) { err(where + ' is not an object'); return; }
      unknownKeys(L, kind === 'arm' ? ARM_KEYS : LEG_KEYS, where);
      var hasTo = L.to !== undefined, hasA = L.a !== undefined, hasB = L.b !== undefined;
      if (hasTo && (hasA || hasB)) warn(where + ' has both to (IK) and a / b (FK); to is used');
      if (hasTo) {
        if (!Array.isArray(L.to) || L.to.length !== 2) err(where + '.to must be [x, y] (got ' + show(L.to) + ')');
        else { finite(L.to[0], where + '.to[0]'); finite(L.to[1], where + '.to[1]'); }
        if (L.bend !== undefined && L.bend !== 1 && L.bend !== -1) err(where + '.bend must be +1 or -1 (got ' + show(L.bend) + ')');
      } else if (hasA || hasB) {
        if (!hasA || !hasB) err(where + ' FK needs both a and b (a straight limb has a === b)');
        if (hasA) finite(L.a, where + '.a');
        if (hasB) finite(L.b, where + '.b');
        if (L.bend !== undefined) warn(where + '.bend is ignored in FK mode');
      } else {
        err(where + ' has neither to (IK) nor a and b (FK)');
      }
      if (L.len !== undefined && finite(L.len, where + '.len')) inRange(L.len, 'len', where + '.len');
      var extra = kind === 'arm' ? 'hand' : 'toe';
      if (L[extra] !== undefined) finite(L[extra], where + '.' + extra);
    };
    var lintPose = function (p, tag) {
      unknownKeys(p, POSE_KEYS, tag + ': pose');
      if (p.hip === undefined) err(tag + ': pose has no hip (hip: [x, y] is required)');
      else if (!Array.isArray(p.hip) || p.hip.length !== 2) err(tag + ': hip must be [x, y] (got ' + show(p.hip) + ')');
      else { finite(p.hip[0], tag + ': hip[0]'); finite(p.hip[1], tag + ': hip[1]'); }
      if (p.torso === undefined) err(tag + ': pose has no torso (torso: degrees is required)');
      else finite(p.torso, tag + ': torso');
      if (p.head !== undefined) finite(p.head, tag + ': head');
      ['spine', 'shrug', 'reach'].forEach(function (k) {
        if (p[k] !== undefined && finite(p[k], tag + ': ' + k)) inRange(p[k], k, tag + ': ' + k);
      });
      var seen = [];
      [['armNear', 'arm'], ['armFar', 'arm'], ['legNear', 'leg'], ['legFar', 'leg']].forEach(function (pair) {
        var key = p[pair[0]] !== undefined ? pair[0] : pair[1];
        var L = p[key];
        if (L === undefined || seen.indexOf(key) >= 0) return;
        seen.push(key);
        lintLimb(L, pair[1], tag + ': ' + key);
      });
      if (p.arm !== undefined && p.armNear !== undefined && p.armFar !== undefined) warn(tag + ': arm is ignored because armNear and armFar are both given');
      if (p.leg !== undefined && p.legNear !== undefined && p.legFar !== undefined) warn(tag + ': leg is ignored because legNear and legFar are both given');
    };

    unknownKeys(raw, SPEC_KEYS, 'spec');
    var rf = raw.frames;
    var haveFrames = Array.isArray(rf) && rf.length > 0;
    if (!haveFrames) {
      err('no frames: "frames" must be a non-empty array of { at, pose }');
    } else {
      var i, f, tag;
      for (i = 0; i < rf.length; i++) {
        f = rf[i]; tag = 'frame ' + i;
        if (!isObj(f)) { err(tag + ' is not an object'); continue; }
        unknownKeys(f, FRAME_KEYS, tag);
        if (!isNum(f.at)) err(tag + ': at is not a finite number (got ' + show(f.at) + ')');
        else if (f.at < 0 || f.at > 1) err(tag + ': at = ' + fmt(f.at) + ' is outside 0..1');
        if (f.ease !== undefined && EASES.indexOf(f.ease) < 0) warn(tag + ': unknown ease ' + show(f.ease) + ' (known: ' + EASES.join(', ') + '); inOut is used');
        if (f.label !== undefined && typeof f.label !== 'string') warn(tag + ': label should be a string');
        if (f.pose !== undefined) {
          if (f.same !== undefined) warn(tag + ': has both pose and same; the pose is used');
          if (!isObj(f.pose)) err(tag + ': pose is not an object');
          else lintPose(f.pose, tag);
        } else if (f.same !== undefined) {
          if (!isInt(f.same) || f.same < 0 || f.same >= rf.length) {
            err(tag + ': same: ' + show(f.same) + ' does not exist (frame indices run 0..' + (rf.length - 1) + ')');
          } else if (ownerOf(rf, i) < 0) {
            err(tag + ': same: ' + f.same + (f.same === i ? ' points at itself' : ' never reaches a frame that has a pose'));
          }
        } else {
          err(tag + ': has neither pose nor same');
        }
      }
      if (isObj(rf[0]) && isNum(rf[0].at) && rf[0].at !== 0) err('first frame must be at 0 (frame 0 is at ' + fmt(rf[0].at) + ')');
      for (i = 1; i < rf.length; i++) {
        if (!isObj(rf[i]) || !isObj(rf[i - 1]) || !isNum(rf[i].at) || !isNum(rf[i - 1].at)) continue;
        if (rf[i].at < rf[i - 1].at) {
          err('frames unsorted: frame ' + i + ' (at ' + fmt(rf[i].at) + ') comes after frame ' + (i - 1) + ' (at ' + fmt(rf[i - 1].at) + '); frames must be sorted by at');
        } else if (rf[i].at === rf[i - 1].at) {
          warn('frames ' + (i - 1) + ' and ' + i + ' are both at ' + fmt(rf[i].at) + ', so the pose jumps there');
        }
      }

      // a limb must keep one mode; a limb given in some frames only is suspicious
      var modes = {};
      [['armNear', 'arm'], ['armFar', 'arm'], ['legNear', 'leg'], ['legFar', 'leg']].forEach(function (pair) {
        var ikIn = [], fkIn = [], noneIn = [];
        for (var q = 0; q < rf.length; q++) {
          if (!isObj(rf[q]) || !isObj(rf[q].pose)) continue;          // "same" frames copy another frame
          var p = rf[q].pose, L = p[pair[0]] !== undefined ? p[pair[0]] : p[pair[1]];
          if (isObj(L) && isPoint(L.to)) ikIn.push(q);
          else if (isObj(L) && (isNum(L.a) || isNum(L.b))) fkIn.push(q);
          else if (L === undefined) noneIn.push(q);
        }
        var s = function (list) { return (list.length > 1 ? 'frames ' : 'frame ') + list.join(', '); };
        modes[pair[0]] = {
          mixed: ikIn.length && fkIn.length ? '(IK in ' + s(ikIn) + '; FK in ' + s(fkIn) + ')' : '',
          missing: noneIn.length && (ikIn.length || fkIn.length) ? s(noneIn) : ''
        };
      });
      [['armNear', 'armFar'], ['legNear', 'legFar']].forEach(function (pair) {      // say it once when both sides agree
        var near = modes[pair[0]], far = modes[pair[1]], both = pair[0] + ' + ' + pair[1];
        var mixed = function (who, many, where) {
          err(who + (many ? ' switch' : ' switches') + ' between IK and FK ' + where + ': a limb must use one mode in every frame');
        };
        var missing = function (who, many, where) {
          warn(who + (many ? ' are' : ' is') + ' not given in ' + where + ' but ' + (many ? 'are' : 'is') + ' in others; there ' +
            (many ? 'they are' : 'it is') + ' drawn straight along the torso line');
        };
        if (near.mixed && near.mixed === far.mixed) mixed(both, true, near.mixed);
        else { if (near.mixed) mixed(pair[0], false, near.mixed); if (far.mixed) mixed(pair[1], false, far.mixed); }
        if (near.missing && near.missing === far.missing) missing(both, true, near.missing);
        else { if (near.missing) missing(pair[0], false, near.missing); if (far.missing) missing(pair[1], false, far.missing); }
      });
    }

    // ---- structure: the rest of the spec
    if (raw.duration !== undefined) {
      if (!isNum(raw.duration) || raw.duration <= 0) err('duration is not a positive finite number (got ' + show(raw.duration) + ')');
      else if (raw.duration < LIMITS.durMin || raw.duration > LIMITS.durMax) warn('duration ' + fmt(raw.duration) + ' is outside ' + LIMITS.durMin + '..' + LIMITS.durMax + ' seconds');
    }
    if (raw.still !== undefined) {
      if (!isNum(raw.still)) err('still is not a finite number (got ' + show(raw.still) + ')');
      else if (raw.still < 0 || raw.still > 1) warn('still = ' + fmt(raw.still) + ' is outside 0..1 (it is clamped)');
    }
    if (raw.focus !== undefined) {
      var fl = typeof raw.focus === 'string' ? [raw.focus] : raw.focus;
      if (!Array.isArray(fl)) warn('focus should be an array of names (known: ' + FOCUS.join(', ') + ')');
      else fl.forEach(function (name) {
        if (FOCUS.indexOf(name) < 0) warn('unknown focus name ' + show(name) + ' (known: ' + FOCUS.join(', ') + ')');
      });
    }
    if (raw.view !== undefined && !validView(raw.view)) err('view must be { x, y, w, h } with finite numbers and w, h greater than 0');
    if (raw.props !== undefined) {
      if (!Array.isArray(raw.props)) err('props must be an array');
      else raw.props.forEach(function (p, pi) {
        var where = 'props[' + pi + ']';
        if (!isObj(p)) { err(where + ' is not an object'); return; }
        if (PROPS.indexOf(p.type) < 0) { err(where + ': unknown prop type ' + show(p.type) + ' (known: ' + PROPS.join(', ') + ')'); return; }
        where += ' (' + p.type + ')';
        unknownKeys(p, PROP_KEYS[p.type], where);
        var need = function (k) { return finite(p[k], where + ': ' + k); };
        var positive = function (k) { if (need(k) && p[k] <= 0) err(where + ': ' + k + ' must be greater than 0 (got ' + fmt(p[k]) + ')'); };
        switch (p.type) {
          case 'bar': if (!isPoint(p.at)) err(where + ': at must be [x, y] with finite numbers (got ' + show(p.at) + ')'); break;
          case 'wall':
            need('x');
            if (p.side !== 'left' && p.side !== 'right') err(where + ': side must be "left" or "right", the solid side of x (got ' + show(p.side) + ')');
            break;
          case 'box': case 'table': need('x'); positive('w'); positive('h'); break;
          case 'chair':
            need('x'); positive('w'); positive('h');
            if (p.back !== undefined && p.back !== null && p.back !== 'left' && p.back !== 'right') err(where + ': back must be "left", "right" or null (got ' + show(p.back) + ')');
            break;
          case 'parallettes': need('x'); positive('h'); break;
          case 'mat': need('x'); positive('w'); break;
          case 'doorframe': need('x'); break;
        }
      });
    }
    if (raw.guides !== undefined) {
      if (!Array.isArray(raw.guides)) err('guides must be an array');
      else raw.guides.forEach(function (g, gi) {
        var where = 'guides[' + gi + ']';
        if (!isObj(g)) { err(where + ' is not an object'); return; }
        if (GUIDES.indexOf(g.type) < 0) { err(where + ': unknown guide type ' + show(g.type) + ' (known: ' + GUIDES.join(', ') + ')'); return; }
        where += ' (' + g.type + ')';
        unknownKeys(g, GUIDE_KEYS[g.type], where);
        var need = function (k) { return finite(g[k], where + ': ' + k); };
        var point = function (k) { if (!isPoint(g[k])) err(where + ': ' + k + ' must be [x, y] with finite numbers (got ' + show(g[k]) + ')'); };
        switch (g.type) {
          case 'vline': need('x'); need('y0'); need('y1'); break;
          case 'hline': need('y'); need('x0'); need('x1'); break;
          case 'label': point('at'); if (typeof g.text !== 'string' || !g.text) err(where + ': text must be a non-empty string'); break;
          case 'arrow': point('from'); point('to'); break;
        }
        if ((g.type === 'vline' || g.type === 'hline') && g.label !== undefined && typeof g.label !== 'string') warn(where + ': label should be a string');
      });
    }
    if (!haveFrames) return finish();

    // ---- geometry, on the normalised spec
    var N = isObj(ref) && normalised.has(ref) ? ref : resolve(typeof ref === 'string' ? ref : raw);
    var F = N.frames, n = F.length, a, b, k;
    var J = F.map(function (fr) { return solveNorm(fr.pose); });
    var fTag = function (q) { return 'frame ' + q + ' (at ' + fmt(F[q].at) + ')'; };
    var segments = [];                         // [i, j, t0, span] for every stretch that is really blended
    for (a = 0; a < n - 1; a++) if (F[a + 1].at > F[a].at) segments.push([a, a + 1, F[a].at, F[a + 1].at - F[a].at]);
    if (n > 1 && F[0].at + 1 - F[n - 1].at > 0) segments.push([n - 1, 0, F[n - 1].at, F[0].at + 1 - F[n - 1].at]);

    // Findings are collected as { where, limb, text } and written as "<where>: <limb> <text>", so that a
    // finding that is identical for the near and the far limb is reported once ("armNear + armFar ...").
    var geo = [];
    var note = function (where, limb, text) { geo.push({ where: where, limb: limb, text: text }); };

    // what can go wrong in one solved figure
    var partsOf = function (Jx) {
      var parts = [];
      parts.push({ name: 'head', limb: null, pts: [['head', Jx.head[1] - BODY.headR]] });
      parts.push({ name: 'hip', limb: null, pts: [['hip', Jx.hip[1]]] });
      parts.push({ name: 'chest', limb: null, pts: [['chest', Jx.chest[1]]] });
      parts.push({ name: 'shoulder', limb: null, pts: [['shoulder', Jx.shoulder[1]]] });
      LIMBS.forEach(function (name) {
        var L = Jx[name];
        if (L.tip) parts.push({ name: name, limb: name, arm: true, pts: [['elbow', L.mid[1]], ['hand', L.end[1]], ['hand tip', L.tip[1]]] });
        else parts.push({ name: name, limb: name, leg: true, pts: [['knee', L.mid[1]], ['ankle', L.end[1]], ['heel', L.heel[1]], ['toe', L.toe[1]]] });
      });
      return parts;
    };
    var lowest = function (part) {             // { point, y, also: [names] } of a part
      var best = part.pts[0], also = [];
      for (var q = 1; q < part.pts.length; q++) if (part.pts[q][1] < best[1]) best = part.pts[q];
      for (q = 0; q < part.pts.length; q++) if (part.pts[q] !== best && part.pts[q][1] < -LIMITS.floorTol) also.push(part.pts[q][0]);
      return { point: best[0], y: best[1], also: also };
    };
    var floorHint = function (part, low) {
      if (part.arm && low.point === 'hand tip' && low.also.length === 0) return '; give the arm a hand angle so the palm lies on the floor, e.g. hand: 0';
      if (part.leg && (low.point === 'toe' || low.point === 'heel') && low.also.indexOf('ankle') < 0) return '; give the leg a toe angle (toe: 0 is a flat foot) or raise the ankle (a flat foot has its ankle at y = 7)';
      return '';
    };
    var floorText = function (part, low, verb) {
      return low.point + ' ' + verb + ' ' + fmt(-low.y) + ' below the floor (y = ' + fmt(low.y) + ')' +
        (low.also.length ? ', also its ' + low.also.join(' and ') : '') + (verb === 'is' ? floorHint(part, low) : '');
    };
    var missText = function (L, kind) {                  // L = a solved IK limb with miss > 0
      var full = (kind === 'arm' ? BODY.upperArm + BODY.foreArm : BODY.thigh + BODY.shin) * L.len;
      var least = Math.abs(kind === 'arm' ? BODY.upperArm - BODY.foreArm : BODY.thigh - BODY.shin) * L.len;
      var got = dist(L.root, L.end);                     // where the clamped limb ends
      var far = got > (full + least) / 2;
      var wanted = far ? got + L.miss : got - L.miss;    // how far away the target really is
      var rootName = kind === 'arm' ? 'shoulder' : 'hip';
      if (far) {
        return 'IK target is out of reach by ' + fmt(L.miss) + ' (the target is ' + fmt(wanted) + ' from the ' + rootName +
          ' at ' + fmtPt(L.root) + '; a straight ' + kind + ' reaches ' + fmt(full) + ')';
      }
      return 'IK target is too close by ' + fmt(L.miss) + ' (the target is ' + fmt(wanted) + ' from the ' + rootName +
        ' at ' + fmtPt(L.root) + '; a folded ' + kind + ' cannot get closer than ' + fmt(least) + ')';
    };
    var missed = function (L) { return L.mode === 'ik' && L.miss > LIMITS.missTol; };

    // at the frames themselves
    for (a = 0; a < n; a++) {
      if (typeof F[a].same === 'number') continue;                      // reported on the frame it copies
      LIMBS.forEach(function (name) {
        if (missed(J[a][name])) note(fTag(a), name, missText(J[a][name], kindOf(name)));
      });
      partsOf(J[a]).forEach(function (part) {
        var low = lowest(part);
        if (low.y < -LIMITS.floorTol) note(fTag(a), part.limb, floorText(part, low, 'is'));
      });
    }
    // between the frames: only what is fine at both ends of the segment and goes wrong on the way
    segments.forEach(function (seg) {
      var worstMiss = {}, worstLow = {};
      for (k = 1; k < 8; k++) {
        var t = seg[2] + seg[3] * k / 8;
        var Jx = solveNorm(poseAt(N, locate(F, t)));
        LIMBS.forEach(function (name) {
          var L = Jx[name];
          if (L.mode === 'ik' && (!worstMiss[name] || L.miss > worstMiss[name].L.miss)) worstMiss[name] = { L: L, t: t };
        });
        partsOf(Jx).forEach(function (part) {
          var low = lowest(part);
          if (!worstLow[part.name] || low.y < worstLow[part.name].low.y) worstLow[part.name] = { part: part, low: low, t: t };
        });
      }
      var where = function (t) {
        return 'between frames ' + seg[0] + ' and ' + seg[1] + ' (worst at t = ' + fmt(t - Math.floor(t)) + ')';
      };
      LIMBS.forEach(function (name) {
        var wm = worstMiss[name];
        if (!wm || !missed(wm.L) || missed(J[seg[0]][name]) || missed(J[seg[1]][name])) return;
        note(where(wm.t), name, missText(wm.L, kindOf(name)) + '; add a frame in between or move the target');
      });
      var ends = {};
      partsOf(J[seg[0]]).forEach(function (part) { ends[part.name] = lowest(part).y; });
      partsOf(J[seg[1]]).forEach(function (part) { ends[part.name] = Math.min(ends[part.name], lowest(part).y); });
      Object.keys(worstLow).forEach(function (name) {
        var wl = worstLow[name];
        if (!(wl.low.y < -LIMITS.floorTol) || ends[name] < -LIMITS.floorTol) return;
        note(where(wl.t), wl.part.limb, floorText(wl.part, wl.low, 'dips'));
      });
    });
    // bend flips and spins, frame to frame
    segments.forEach(function (seg) {
      var i0 = seg[0], i1 = seg[1], A = F[i0].pose, B = F[i1].pose;
      var pair = 'frames ' + i0 + ' -> ' + i1;
      var spin = function (limb, what, v0, v1) {
        if (isNum(v0) && isNum(v1) && Math.abs(v1 - v0) > 180) {
          note(pair, limb, what + ' turns ' + fmt(Math.abs(v1 - v0)) + ' degrees (' + fmt(v0) + ' to ' + fmt(v1) +
            '); angles blend numerically without wrap-around, so write them continuously (for example -90, 0, 90 rather than -90 then 270), or add a frame part-way if the spin is intended');
        }
      };
      spin(null, 'torso', A.torso, B.torso);
      spin(null, 'head', A.head, B.head);
      LIMBS.forEach(function (name) {
        var LA = A[name], LB = B[name], kind = kindOf(name);
        if (LA.to && LB.to) {
          if (LA.bend !== LB.bend) {
            var solved = J[i1][name];
            var other = ik(solved.root, LB.to, (kind === 'arm' ? BODY.upperArm : BODY.thigh) * LB.len,
              (kind === 'arm' ? BODY.foreArm : BODY.shin) * LB.len, LA.bend);
            var jump = dist(other.mid, solved.mid);
            if (jump >= 1.5) {
              note(pair, name, 'bend changes from ' + (LA.bend > 0 ? '+1' : '-1') + ' to ' + (LB.bend > 0 ? '+1' : '-1') +
                ', so the ' + (kind === 'arm' ? 'elbow' : 'knee') + ' jumps ' + fmt(jump) + ' units when the loop reaches frame ' + i1 +
                ' (bend is taken from the earlier frame; keep it constant, or change it only while the limb is straight)');
            }
          }
        } else if (!LA.to && !LB.to) {
          spin(name, 'angle a', LA.a, LB.a);
          spin(name, 'angle b', LA.b, LB.b);
        }
        var extra = kind === 'arm' ? 'hand' : 'toe';
        spin(name, extra + ' angle', LA[extra], LB[extra]);
      });
    });
    // write them out, merging near / far twins
    var twin = { armNear: 'armFar', legNear: 'legFar' };
    geo.forEach(function (g, gi) {
      if (g.merged) return;
      var who = g.limb;
      if (who && twin[who]) {
        for (var q = gi + 1; q < geo.length; q++) {
          var h = geo[q];
          if (!h.merged && h.limb === twin[who] && h.where === g.where && h.text === g.text) { h.merged = true; who = who + ' + ' + h.limb; break; }
        }
      }
      warn(g.where + ': ' + (who ? who + ' ' : '') + g.text);
    });
    // a last frame at 1 is never blended back to frame 0, so it must already equal it
    if (n > 1 && F[n - 1].at === 1 && F[0].at === 0) {
      var p0 = jointPoints(J[0]), p1 = jointPoints(J[n - 1]), worst = 0;
      for (b = 0; b < p0.length; b++) worst = Math.max(worst, dist(p0[b], p1[b]));
      if (worst > 0.5) {
        warn('the last frame is at 1 but does not match frame 0 (joints differ by up to ' + fmt(worst) +
          ' units), so the loop jumps when it restarts; end with { at: 1, same: 0 }');
      }
    }
    return finish();
  }

  function lintAll() {
    var out = {};
    ids().forEach(function (id) {
      var findings = lint(id);
      if (findings.length) out[id] = findings;
    });
    return out;
  }

  // --------------------------------------------------------------------------------------------- public API
  var api = Object.freeze({
    VERSION: VERSION,
    BODY: BODY, RANGE: RANGE, FOCUS: FOCUS, EASES: EASES, LIMBS: LIMBS, PROPS: PROPS, DIMS: DIMS, LIMITS: LIMITS,
    G: G,
    register: register, registerAll: registerAll, unregister: unregister, clear: clear,
    has: has, ids: ids, get: get, normalise: normalise,
    solve: solve, sample: sample, blend: blend, ease: ease,
    frameTimes: frameTimes, bounds: bounds, propBox: propBox,
    lint: lint, lintAll: lintAll
  });

  var root = typeof window !== 'undefined' ? window : globalThis;
  root.CaliFigureCore = api;
})();
