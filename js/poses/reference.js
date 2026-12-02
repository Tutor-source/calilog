/*
 * js/poses/reference.js  ->  registers 9 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 * THE REFERENCE POSE FILE. Every later pose file copies its shape and its rules. Pose format and API: the
 * header of js/figure-core.js. Look at poses with tools/contact-sheet.html (its header has the commands).
 * Requires js/figure-core.js to be loaded first. Pure data + maths: no DOM, works from file:// and in Node.
 *
 *   push-up  pike-push-up  pull-up  scapular-pull-up  tuck-l-sit  planche-lean  box-pike-hold
 *   hollow-body-hold  bulgarian-split-squat
 *
 * FILE SHAPE
 *   (function () { 'use strict'; var C = window.CaliFigureCore; var G = C.G; ...helpers...;
 *     (function () { ...one exercise: compute the key points, then C.register(id, spec)... })(); ... })();
 *   Each exercise lives in its own small IIFE so its local names (hand, tip, top, bot) do not collide.
 *   Compute contacts with helpers instead of typing magic numbers; keep only "design" numbers literal
 *   (an angle, a lean, a height) and name them.
 *
 * AUTHORING RULES (the checklist every exercise must pass)
 *   1. Contacts are exact. A planted palm's grip point IS the support point: [x, 0] on the floor, the bar
 *      centre, the parallette handle centre. A planted foot is placed from its contact point with
 *      G.ankleFromToe(tip, toeDeg) / G.ankleFromHeel(heel, toeDeg) / G.ankleFlat(x), and gives "toe"
 *      explicitly in every frame. Planted points never move between frames unless the move really moves
 *      them (walking the hands in, for example).
 *   2. Locked limbs are visibly straight: place the ROOT so that the target is exactly the limb length
 *      away (arm 62 shoulder-to-grip, leg 87 hip-to-ankle). G.hipFromShoulder(S, torso, shrug, reach)
 *      places the body from a shoulder you have put exactly 62 from the hand.
 *   3. Nothing passes through the floor or a prop, the head never touches the floor, the head stays
 *      clear of a bar (head centre at least headR 10.5 + bar radius 2.5 = 13 from the bar centre).
 *   4. A planted foot that ROLLS (toe angle changes while the toe tip stays put) needs a half-way frame:
 *      IK targets blend along a straight line while the real ankle moves on an arc, so without one the
 *      toes dip into the floor between frames (lint reports it). One half-way frame per
 *      roll of about 50 degrees keeps the dip and the slide of the toe tip under 0.6. Arrive at the half-way frame with
 *      ease 'in' and leave it arriving at the next with ease 'out' so the motion does not stall there.
 *   5. Loops are seamless and paced like the real move: a rep is 3 to 4.5 s with the lowering phase
 *      slower than the lifting phase and short pauses made with "same" frames; a hold is a 6 to 8 s
 *      loop that moves in (~1.5 s), stays for most of the loop, and comes out. End a rep with
 *      { at: 1, same: 0 }; a hold may simply end with its last frame below 1 (the loop closes to frame 0).
 *   6. key: true on the most recognisable frame (the bottom of a push-up, the top of a pull-up, the
 *      held position of a hold); thumbnails use it. If that frame is unreadable at 40 px (the flat
 *      bottom of a push-up), also set still: to a clearer loop position (push-up uses 0.3).
 *   7. Labels are short imperative coaching phrases (28 characters at most) naming what to do in the
 *      phase that STARTS at that frame. A label stays in force until the next labelled frame, so label
 *      only where the instruction changes ('' shows nothing).
 *   8. lint must be clean: C.lint(id) returns [] (the contact sheet shows "lint clean"). Extra keys on
 *      specs, frames or poses are lint warnings unless they start with "_".
 *   9. Use the anatomical bend defaults (leave bend out). Use len < 1 only for a limb that really points
 *      toward or away from the viewer (flared elbows at the bottom of a push-up: 0.86).
 *  10. The figure faces +x when standing. Floor exercises put the head toward +x (torso near 0 face-down,
 *      near 180 face-up). The near leg is the working / front leg.
 *
 * USEFUL NUMBERS (figure units, about cm; angles in degrees)
 *   Body: arm 62 locked (upper 30 + fore 32), leg 87 (thigh 44 + shin 43), torso 52, chest to crown 29,
 *     ankle to toe tip 16.55 at 25.02 degrees below the foot line.
 *   Palm on the floor: arm { to: [x, 0], hand: 0 } (fingers toward +x; without hand the hand would point
 *     down into the floor).
 *   On the toes, head toward +x: leg { to: G.ankleFromToe([x, 0], toe), toe } with toe -55 (heels pushed
 *     back) to -76 (foot square to the shin); the ankle is then about 16 above the floor.
 *   Flat foot: leg { to: G.ankleFlat(x), toe: 0 } (ankle at y 7, heel x - 5, toe tip x + 15).
 *   Straight-arm plank (push-up top): torso about 20, shoulders 62 over the hands, toe tips about 130
 *     behind the hands. Push-up bottom: torso about -1, shoulder 17 above the floor, hands 12 behind it.
 *   Pike push-up: hands 70 in front of the toe tips, top torso about -58 with the hips about 100 high;
 *     bottom torso about -62 with the crown 28 in front of the hands at y 3.
 *   Bar: [0, 232] (a 225 bar leaves the toes of a 175 cm dead hang touching the floor). Dead hang: hip =
 *     G.hipFromShoulder([bx, by - 62], 86, 7) with shrug 7; top of a pull-up: shoulder 21 behind and 12
 *     below the bar, shrug -3, reach -3, torso 96, the chin then clears the bar.
 *   Straight legs with pointed toes (FK): { a: d, b: d, toe: d }, d = -75 in a hang (a little forward).
 *   Parallettes: { type: 'parallettes', x: 0, h: 20 }; grip at [0, 20] with hand: 0; locked support
 *     shoulder = G.polar([0, 20], 88, 62). Support hold: shrug -4 (pressed down); relaxed: shrug 6.
 *   Tuck: torso 84, spine 0.5, thigh 52 degrees up from the hip, shin -95, toe -80 (feet clear of the post).
 *   Planche lean: shoulders 13 in front of the hands, reach 5, spine 0.35, torso about 22; the toes roll
 *     from -55 to about -106.
 *   Chair: { type: 'chair', x, w: 42, h: 45, back: 'left' } (seat 45 high). Box pike: hands [0, 0],
 *     shoulder [0, 62], hip [0, 118] (shrug 4, torso -90); legs then slope about 40 degrees down to the
 *     seat (truly horizontal legs would need a box about 105 high).
 *   Lying on the back: hip [0, 13] (the head centre at the same height rests on the 2.5-thick mat).
 *     Hollow: torso 164, spine 0.6, head 18, arms FK 172, legs FK 24 with toe 24.
 *   Bulgarian split squat: chair seat edge at x 0, rear ankle [-4, 48] with toe 200 (instep on the seat),
 *     front ankle G.ankleFlat(76); bottom hip [34, 50] gives a level front thigh and the rear knee 10
 *     above the floor.
 *
 * Helpers below (local to this file, copy what you need): solve (bisection), line (straight body on
 * its toes), lineTo (straight body from a shoulder point to a planted toe tip), plank (straight-arm plank
 * from the hand), meet (circle intersection), hipAt (body from a shoulder point).
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;                  // 62: shoulder to grip, arm locked
  var LEG = B.thigh + B.shin;                        // 87: hip to ankle, leg locked
  var TOE_R = Math.hypot(B.foot, B.ankleH);          // 16.55: ankle to toe tip
  var TOE_OFF = Math.atan2(B.ankleH, B.foot) * 180 / Math.PI;   // 25.02: toe deg minus angle(ankle, toe tip)

  // ---- small solvers -------------------------------------------------------------------------------------
  // root of f between lo and hi (f(lo) and f(hi) must differ in sign)
  function solve(f, lo, hi) {
    var flo = f(lo);
    for (var i = 0; i < 60; i++) {
      var m = (lo + hi) / 2, fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return (lo + hi) / 2;
  }
  // a planted foot: the toe angle that puts the toe tip at "tip" for an ankle at "ankle"
  function toeDegFor(ankle, tip) { return G.angle(ankle, tip) + TOE_OFF; }

  // A straight body (legs in line with the torso) on its toes. tip = toe tip on the support, toe = foot
  // angle, deg = body angle (ankle -> hip -> chest). Returns the pose parts and the shoulder.
  function line(tip, toe, deg, o) {
    o = o || {};
    var ankle = G.ankleFromToe(tip, toe);
    var hip = G.polar(ankle, deg, LEG);
    return { hip: hip, torso: deg, ankle: ankle, toe: toe,
             shoulder: G.shoulderFromHip(hip, deg, o.shrug || 0, o.reach || 0) };
  }
  // A straight body whose shoulder is at S and whose toe tip is at tip (the foot angle is solved).
  function lineTo(S, tip, o) {
    o = o || {};
    function ankleAt(deg) {
      return G.polar(G.hipFromShoulder(S, deg, o.shrug || 0, o.reach || 0), deg + 180, LEG);
    }
    var base = G.angle(tip, S);
    // turning the body clockwise from the shoulder-to-toe line lifts the ankle off the floor: the root
    // on that side is the one with the ankle above the toe tip
    var deg = solve(function (d) { return G.dist(ankleAt(d), tip) - TOE_R; }, base - 25, base);
    var ankle = ankleAt(deg);
    return { hip: G.hipFromShoulder(S, deg, o.shrug || 0, o.reach || 0), torso: deg, ankle: ankle,
             toe: toeDegFor(ankle, tip), shoulder: S };
  }
  // A straight-arm plank: palm at hand, arm exactly locked with the shoulder o.lean units in front of the
  // hand (default 0 = straight above it), body straight on its toes with the foot at angle toe.
  // Returns line() parts plus tip, the toe tip on the floor (the solved distance from the hands).
  function plank(hand, toe, o) {
    o = o || {};
    var lean = o.lean || 0, up = Math.sqrt(ARM * ARM - lean * lean);
    var deg = solve(function (d) { return line([0, 0], toe, d, o).shoulder[1] - (hand[1] + up); }, 0, 45);
    var tip = [hand[0] + lean - line([0, 0], toe, deg, o).shoulder[0], 0];
    var b = line(tip, toe, deg, o);
    b.tip = tip;
    return b;
  }
  // the upper crossing point of the circles (p, r1) and (q, r2)
  function meet(p, r1, q, r2) {
    var d = G.dist(p, q), a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    var h = Math.sqrt(Math.max(0, r1 * r1 - a * a)), m = G.polar(p, G.angle(p, q), a);
    var u = G.dir(G.angle(p, q) + 90), c1 = G.add(m, G.scale(u, h)), c2 = G.add(m, G.scale(u, -h));
    return c1[1] >= c2[1] ? c1 : c2;
  }
  // hanging or supported with the arm straight: hip for a shoulder at S
  function hipAt(S, torso, shrug, reach) { return G.hipFromShoulder(S, torso, shrug || 0, reach || 0); }

  // ---- 1. push-up ----------------------------------------------------------------------------------------
  (function () {
    var hand = [0, 0], toe = -76;
    var top = plank(hand, toe, { reach: 2, lean: 4 });   // hands under the shoulders
    var tip = top.tip;
    var bot = line(tip, toe, solve(function (d) { return line(tip, toe, d, { reach: -3 }).shoulder[1] - 17; }, -10, 30), { reach: -3 });
    var legs = { to: top.ankle, toe: toe };
    // len < 1 at the bottom: the elbows flare about 45 degrees, so the arms are foreshortened in side view
    function pose(b, reach, spine, len) {
      return { hip: b.hip, torso: b.torso, spine: spine, reach: reach, head: 0,
               arm: { to: hand, hand: 0, len: len }, leg: legs };
    }
    C.register('push-up', {
      duration: 4, focus: ['arms', 'chest', 'core'],
      still: 0.3,   // mid-descent: the flat bottom (key frame) reads as a line at list size
      frames: [
        { at: 0, label: 'Lower with control', pose: pose(top, 2, 0.1, 1) },
        { at: 0.5, label: 'Press the floor away', key: true, pose: pose(bot, -3, 0.1, 0.86) },
        { at: 0.56, same: 1 },
        { at: 0.86, label: 'Lock out, body long', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 2. pike-push-up -----------------------------------------------------------------------------------
  (function () {
    var tip = [0, 0], toe = -35;
    var ankle = G.ankleFromToe(tip, toe);
    var legs = { to: ankle, toe: toe };
    var SH = 4, hand = [70, 0];
    // top: straight legs, and hip -> shoulder -> hand one straight line (arms in line with the back)
    var topHip = meet(ankle, LEG, hand, B.torso + SH + ARM);
    var top = { hip: topHip, torso: G.angle(topHip, hand) };
    // bottom: the crown just above the floor IN FRONT of the hands; the straight legs keep the hips high
    var HEADB = -12, crown = [hand[0] + 28, 3];
    function hipFor(t) {
      var chest = G.polar(crown, t - HEADB + 180, B.neck + 2 * B.headR);
      return G.polar(chest, t + 180, B.torso);
    }
    var tb = solve(function (t) { return G.dist(hipFor(t), ankle) - LEG; }, -89, -45);
    var bot = { hip: hipFor(tb), torso: tb };
    function pose(b, shrug, head, len) {
      return { hip: b.hip, torso: b.torso, shrug: shrug, head: head, arm: { to: hand, hand: 0, len: len }, leg: legs };
    }
    C.register('pike-push-up', {
      duration: 4.5, focus: ['shoulders', 'arms'],
      frames: [
        { at: 0, label: 'Head forward and down', pose: pose(top, SH, 0, 1) },
        { at: 0.5, label: 'Press back to the V', key: true, pose: pose(bot, 1, HEADB, 0.86) },
        { at: 0.56, same: 1 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- bar shared by the hanging exercises ---------------------------------------------------------------
  var BAR = [0, 232];

  // ---- 3. pull-up ----------------------------------------------------------------------------------------
  (function () {
    var hangS = G.polar(BAR, -90, ARM);                   // arms locked straight down from the bar
    var topS = [BAR[0] - 21, BAR[1] - 12];
    function legs(a) { return { a: a, b: a, toe: a }; }   // straight legs, toes pointed
    C.register('pull-up', {
      duration: 4.5, focus: ['back', 'arms'],
      props: [{ type: 'bar', at: BAR }],
      frames: [
        { at: 0, label: 'Pull elbows to your ribs',
          pose: { hip: hipAt(hangS, 86, 7), torso: 86, spine: 0.3, shrug: 7, arm: { to: BAR }, leg: legs(-75) } },
        { at: 0.3, label: 'Lower all the way', key: true,
          pose: { hip: hipAt(topS, 96, -3, -3), torso: 96, spine: 0.3, shrug: -3, reach: -3, head: 8,
                  arm: { to: BAR }, leg: legs(-76) } },
        { at: 0.38, same: 1 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 4. scapular-pull-up -------------------------------------------------------------------------------
  (function () {
    var S = G.polar(BAR, -90, ARM);                       // the arms never bend: the shoulder joint stays put
    function legs(a) { return { a: a, b: a, toe: a }; }
    C.register('scapular-pull-up', {
      duration: 4, focus: ['shoulders', 'back'],
      props: [{ type: 'bar', at: BAR }],
      frames: [
        { at: 0, label: 'Pull shoulders down',
          pose: { hip: hipAt(S, 88, 7), torso: 88, spine: 0.2, shrug: 7, arm: { to: BAR }, leg: legs(-82) } },
        { at: 0.35, label: 'Hold, chest up', key: true,
          pose: { hip: hipAt(S, 92, -3, -3), torso: 92, spine: 0, shrug: -3, reach: -3, head: -6,
                  arm: { to: BAR }, leg: legs(-84) } },
        { at: 0.55, label: 'Relax into the hang', same: 1 },
        { at: 0.9, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 5. tuck-l-sit -------------------------------------------------------------------------------------
  (function () {
    var H = [0, 20];                                      // the near parallette handle
    var S = G.polar(H, 88, ARM);                          // arms locked, shoulders a touch ahead of the hands
    var feetDown = { to: G.ankleFlat(52), toe: 0 };
    var sit = { hip: hipAt(S, 92, 6), torso: 92, shrug: 6, arm: { to: H, hand: 0 }, leg: feetDown };
    var press = { hip: hipAt(S, 90, -4), torso: 90, shrug: -4, arm: { to: H, hand: 0 }, leg: feetDown };
    // feet just off the floor on the way up and down (so the toes never dip into the floor)
    var lift = { hip: hipAt(S, 88, -4), torso: 88, spine: 0.2, shrug: -4, arm: { to: H, hand: 0 },
                 leg: { to: [44, 17], toe: -40 } };
    var tuckHip = hipAt(S, 84, -4);
    var knee = G.polar(tuckHip, 52, B.thigh);                  // thighs up toward the chest
    var tuck = { hip: tuckHip, torso: 84, spine: 0.5, shrug: -4, head: 8, arm: { to: H, hand: 0 },
                 leg: { to: G.polar(knee, -95, B.shin), toe: -80 } };  // shins hang, toes pointed down
    C.register('tuck-l-sit', {
      duration: 8, hold: true, focus: ['core', 'shoulders', 'arms'],
      props: [{ type: 'parallettes', x: H[0], h: H[1] }],
      frames: [
        { at: 0, label: 'Lock arms, press down', pose: sit },
        { at: 0.1, pose: press },
        { at: 0.16, label: 'Knees to chest, hold', pose: lift },
        { at: 0.24, key: true, pose: tuck },
        { at: 0.82, label: 'Lower with control', same: 3 },
        { at: 0.88, same: 2 },
        { at: 0.94, same: 1 }
      ]
    });
  })();

  // ---- 6. planche-lean -----------------------------------------------------------------------------------
  (function () {
    // The toe tips stay planted while the feet roll from toes-tucked (-55) toward the tops of the toes.
    // Rolling is an arc about the toe tip but IK targets blend along a straight line, so a half-way frame
    // keeps the toes out of the floor; eases 'in' then 'out' keep the motion smooth through it.
    var hand = [0, 0];
    var start = plank(hand, -55, { reach: 2 }), tip = start.tip;
    function leanBy(dx, reach, spine) {
      var b = lineTo(G.add(hand, [dx, Math.sqrt(ARM * ARM - dx * dx)]), tip, { reach: reach });
      return pose(b, reach, spine);
    }
    function pose(b, reach, spine) {
      return { hip: b.hip, torso: b.torso, spine: spine, reach: reach, head: 4,
               arm: { to: hand, hand: 0 }, leg: { to: b.ankle, toe: b.toe } };
    }
    C.register('planche-lean', {
      duration: 7, hold: true, focus: ['shoulders', 'wrists', 'core'],
      guides: [{ type: 'vline', x: hand[0], y0: 0, y1: 92, label: 'shoulders past your hands' }],
      frames: [
        { at: 0, ease: 'out', label: 'Lean past your hands', pose: pose(start, 2, 0.1) },
        { at: 0.09, ease: 'in', pose: leanBy(6.5, 3.5, 0.2) },
        { at: 0.18, ease: 'out', label: 'Hold, arms locked', key: true, pose: leanBy(13, 5, 0.35) },
        { at: 0.8, label: 'Back to plank', same: 2 },
        { at: 0.9, ease: 'in', same: 1 }
      ]
    });
  })();

  // ---- 7. box-pike-hold ----------------------------------------------------------------------------------
  (function () {
    var SH = 4;
    var hipTop = hipAt([0, ARM], -90, SH);                // hands at [0, 0], shoulders and hips stacked above
    var SEAT = 45;
    // straight legs from the hip down to the seat, foot at right angles to the shin, toe tip on the seat
    function footFor(legDeg) {
      var ankle = G.polar(hipTop, legDeg, LEG), toe = legDeg + 90;
      return { ankle: ankle, toe: toe, tip: G.foot(ankle, toe).toe };
    }
    var ld = solve(function (d) { return footFor(d).tip[1] - SEAT; }, -175, -95);
    var ft = footFor(ld);
    var legs = { to: ft.ankle, toe: ft.toe };
    var chair = { type: 'chair', x: ft.tip[0] - 32, w: 42, h: SEAT, back: 'left' };
    // entry: a longer pike, hips lower and further from the hands, arms in line with the back
    var hip0 = G.polar(ft.ankle, 16, LEG);
    var t0 = solve(function (t) { return G.polar(G.shoulderFromHip(hip0, t, SH, 0), t, ARM)[1]; }, -85, -30);
    var hand0 = G.polar(G.shoulderFromHip(hip0, t0, SH, 0), t0, ARM); hand0[1] = 0;
    C.register('box-pike-hold', {
      duration: 8, hold: true, focus: ['shoulders', 'arms'],
      props: [chair],
      guides: [{ type: 'vline', x: 0, y0: 0, y1: hipTop[1] + 12, label: 'hips over hands' }],
      frames: [
        { at: 0, label: 'Walk your hands in',
          pose: { hip: hip0, torso: t0, shrug: SH, arm: { to: hand0, hand: 0 }, leg: legs } },
        { at: 0.2, label: 'Hips over shoulders, hold', key: true,
          pose: { hip: hipTop, torso: -90, shrug: SH, arm: { to: [0, 0], hand: 0 }, leg: legs } },
        { at: 0.82, label: 'Walk back out', same: 1 }
      ]
    });
  })();

  // ---- 8. hollow-body-hold -------------------------------------------------------------------------------
  (function () {
    var HIP = [0, 13];
    function pose(torso, spine, head, armDeg, legDeg) {
      return { hip: HIP, torso: torso, spine: spine, head: head, arm: { a: armDeg, b: armDeg },
               leg: { a: legDeg, b: legDeg, toe: legDeg } };
    }
    C.register('hollow-body-hold', {
      duration: 7, hold: true, focus: ['core'],
      props: [{ type: 'mat', x: -125, w: 240 }],
      frames: [
        { at: 0, label: 'Press low back down', pose: pose(180, 0, 0, 180, 0) },
        { at: 0.18, label: 'Hold the banana shape', key: true, pose: pose(164, 0.6, 18, 172, 24) },
        { at: 0.8, label: 'Lower slowly', same: 1 }
      ]
    });
  })();

  // ---- 9. bulgarian-split-squat --------------------------------------------------------------------------
  (function () {
    var SEAT = 45;
    var chair = { type: 'chair', x: -42, w: 42, h: SEAT, back: 'left' };
    var rear = { to: [-4, SEAT + 3], toe: 200 };            // instep on the seat, toes pointing back
    var front = { to: G.ankleFlat(76), toe: 0 };            // flat foot
    function pose(hip, torso, head) {
      return { hip: hip, torso: torso, head: head, arm: { a: -92, b: -88 }, legNear: front, legFar: rear };
    }
    C.register('bulgarian-split-squat', {
      duration: 4, focus: ['legs', 'hips'],
      props: [chair],
      frames: [
        { at: 0, label: 'Lower slowly', pose: pose([54, 89], 84, 0) },
        { at: 0.5, label: 'Drive up through the heel', key: true, pose: pose([34, 50], 78, 4) },
        { at: 0.56, same: 1 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();
})();
