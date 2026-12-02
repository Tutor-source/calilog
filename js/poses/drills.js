/*
 * js/poses/drills.js  ->  registers 13 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 * Warm-up, mobility and stretch drills. Same conventions as js/poses/reference.js (read its header); pose
 * format and API: the header of js/figure-core.js. Requires js/figure-core.js to be loaded first.
 *
 *   scapular-push-up  wrist-rocks  palm-lifts  wrist-circles  arm-circles  downward-dog  wrist-stretch
 *   doorway-chest-stretch  childs-pose  deep-squat-hold  pigeon-stretch  thread-the-needle  easy-walk
 *
 * Side-view compromises (honest notes): wrist-circles spins the hand in the picture plane (a real wrist
 * traces a cone), doorway-chest-stretch and thread-the-needle show arms that point toward or away from the
 * viewer with len foreshortening, pigeon-stretch shows the folded front shin foreshortened.
 * Floor exercises put the head toward +x. Hands on the floor are at x 0 unless a drill needs otherwise.
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;                  // 62: shoulder to grip, arm locked
  var LEG = B.thigh + B.shin;                        // 87: hip to ankle, leg locked
  var TORSO = B.torso;
  var RAD = 180 / Math.PI;

  // ---- small solvers (copied from reference.js, pose files do not depend on each other) -----------------
  function solve(f, lo, hi) {
    var flo = f(lo);
    for (var i = 0; i < 60; i++) {
      var m = (lo + hi) / 2, fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return (lo + hi) / 2;
  }
  // the upper crossing point of the circles (p, r1) and (q, r2)
  function meet(p, r1, q, r2) {
    var d = G.dist(p, q), a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    var h = Math.sqrt(Math.max(0, r1 * r1 - a * a)), m = G.polar(p, G.angle(p, q), a);
    var u = G.dir(G.angle(p, q) + 90), c1 = G.add(m, G.scale(u, h)), c2 = G.add(m, G.scale(u, -h));
    return c1[1] >= c2[1] ? c1 : c2;
  }
  // distance from the hip to the shoulder joint for a given shrug / reach
  function spineLen(shrug, reach) { return Math.hypot(TORSO + (shrug || 0), reach || 0); }
  // torso angle that puts the shoulder joint at S when the hip is at "hip"
  function torsoFor(hip, S, shrug, reach) { return G.angle(hip, S) + Math.atan2(reach || 0, TORSO + (shrug || 0)) * RAD; }
  // On all fours: the knee K stays planted and the shoulder is at S; returns the hip and the torso angle.
  function kneeBody(K, S, shrug, reach) {
    var hip = meet(K, B.thigh, S, spineLen(shrug, reach));
    return { hip: hip, torso: torsoFor(hip, S, shrug, reach) };
  }
  // A straight body on its toes, copied from reference.js plank(): body straight, arm locked with the
  // shoulder "lean" units in front of the hand. Returns hip, torso, ankle, toe, tip and the shoulder.
  function plank(hand, toe, lean) {
    var up = Math.sqrt(ARM * ARM - lean * lean);
    function line(d) {
      var ankle = G.ankleFromToe([0, 0], toe), hip = G.polar(ankle, d, LEG);
      return { ankle: ankle, hip: hip, shoulder: G.shoulderFromHip(hip, d, 0, 0) };
    }
    var deg = solve(function (d) { return line(d).shoulder[1] - (hand[1] + up); }, 0, 45);
    var l0 = line(deg), tip = [hand[0] + lean - l0.shoulder[0], 0];
    var ankle = G.ankleFromToe(tip, toe);
    var hip = G.polar(ankle, deg, LEG);
    return { hip: hip, torso: deg, ankle: ankle, toe: toe, tip: tip, shoulder: G.shoulderFromHip(hip, deg, 0, 0) };
  }

  // kneeling foot, instep on the floor with the toes pointing back: ankle just above the floor
  var KNEEL_ANKLE_Y = 4;
  var KNEEL_TOE = 200;
  function kneelFoot(K) { return { to: [K[0] - B.shin, KNEEL_ANKLE_Y], toe: KNEEL_TOE }; }

  // ---- 1. scapular-push-up -------------------------------------------------------------------------------
  (function () {
    var hand = [0, 0], toe = -76;
    var base = plank(hand, toe, 4);                       // straight-arm plank, hands under the shoulders
    var ankle = base.ankle;
    // arms locked: the shoulder joint moves on the circle around the hand; the body is straight from the
    // ankle to the shoulder, only the chest moves relative to it (reach / shrug)
    function pose(reach, shrug, spine, head) {
      var D = spineLen(shrug, reach);
      var S = meet(ankle, LEG + D, hand, ARM);
      var hip = G.polar(ankle, G.angle(ankle, S), LEG);
      return { hip: hip, torso: torsoFor(hip, S, shrug, reach), reach: reach, shrug: shrug, spine: spine, head: head,
               arm: { to: hand, hand: 0 }, leg: { to: ankle, toe: toe } };
    }
    var apart = pose(6, -2, 0.45, 6), sunk = pose(-5, 1, -0.3, -6);
    C.register('scapular-push-up', {
      duration: 4.2, focus: ['shoulders', 'back', 'core'],
      guides: [{ type: 'label', at: [40, 32], text: 'arms locked' }],
      frames: [
        { at: 0, label: 'Sink the chest, arms locked', key: true, pose: apart },
        { at: 0.46, label: 'Push away, round upper back', pose: sunk },
        { at: 0.56, same: 1 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- all fours base shared by wrist-rocks, palm-lifts, wrist-stretch and thread-the-needle ----------------
  var KNEE = [-50, 4];                                    // knee joint 4 above the floor, hip about over it

  // ---- 2. wrist-rocks ------------------------------------------------------------------------------------
  (function () {
    var hand = [0, 0];
    function pose(sx) {
      var S = [sx, Math.sqrt(ARM * ARM - sx * sx)];       // arms locked: shoulder on the circle around the hand
      var b = kneeBody(KNEE, S, 0, 0);
      return { hip: b.hip, torso: b.torso, head: 8, arm: { to: hand, hand: 0 }, leg: kneelFoot(KNEE) };
    }
    C.register('wrist-rocks', {
      duration: 4, focus: ['wrists', 'shoulders'],
      guides: [{ type: 'vline', x: 9, y0: 0, y1: 26, label: 'past your fingers' }],
      frames: [
        { at: 0, label: 'Rock forward over fingers', pose: pose(-1) },
        { at: 0.42, label: 'Rock back, palms flat', key: true, pose: pose(14) },
        { at: 0.5, same: 1 },
        { at: 0.92, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 3. palm-lifts -------------------------------------------------------------------------------------
  (function () {
    var tip = [9, 0], lift = 46;
    // the heel of the palm rises while the fingertips stay put: the hand turns about its tip
    function grip(a) { return G.polar(tip, 180 - a, B.hand); }
    function pose(a) {
      var end = a ? grip(a) : [0, 0];
      var S = [end[0], end[1] + ARM];
      var b = kneeBody(KNEE, S, 0, 0);
      return { hip: b.hip, torso: b.torso, head: 8, arm: { to: end, hand: -a }, leg: kneelFoot(KNEE) };
    }
    C.register('palm-lifts', {
      duration: 3.6, focus: ['wrists', 'arms'],
      guides: [{ type: 'arrow', from: [-6, 2], to: [-6, 15] }],
      frames: [
        { at: 0, label: 'Lift palms, fingers down', pose: pose(0) },
        { at: 0.18, ease: 'in', pose: pose(lift / 2) },
        { at: 0.32, ease: 'out', key: true, pose: pose(lift) },
        { at: 0.46, label: 'Lower your palms slowly', same: 2 },
        { at: 0.58, ease: 'in', same: 1 },
        { at: 0.9, ease: 'out', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 4. wrist-circles ----------------------------------------------------------------------------------
  (function () {
    var feet = { to: G.ankleFlat(0), toe: 0 };
    // forearms held in front, elbows by the ribs; the hand turns through full circles about the wrist
    function pose(h) {
      return { hip: [0, 94], torso: 90, head: 0,
               armNear: { a: -92, b: 14, hand: h }, armFar: { a: -96, b: 20, hand: h - 8 }, leg: feet };
    }
    function f(at, h, extra) {
      var o = { at: at, ease: 'linear', pose: pose(h) };
      for (var k in extra) o[k] = extra[k];
      return o;
    }
    C.register('wrist-circles', {
      duration: 7, focus: ['wrists', 'arms'],
      view: { x: -30, y: 36, w: 100, h: 156 },
      frames: [
        f(0, 0, { label: 'Slow full circles' }),
        f(0.125, 90, {}),
        f(0.25, 180, { key: true }),
        f(0.375, 270, { ease: 'out' }),
        f(0.5, 360, { label: 'Now the other way', ease: 'inOut' }),
        f(0.625, 270, {}),
        f(0.75, 180, {}),
        f(0.875, 90, {}),
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 5. arm-circles ------------------------------------------------------------------------------------
  (function () {
    var feet = { to: G.ankleFlat(0), toe: 0 };
    // near arm at angle a, far arm half a turn behind it; straight arms (a === b)
    function pose(a) {
      return { hip: [0, 94], torso: 90, head: 0, shrug: 0,
               armNear: { a: a, b: a }, armFar: { a: a + 180, b: a + 180 }, leg: feet };
    }
    var angles = [-90, -45, 0, 45, 90, 135, 180, 225, 270];
    var frames = [];
    var i;
    for (i = 0; i < angles.length; i++) {
      frames.push({ at: i / 16, ease: 'linear', pose: pose(angles[i]) });
    }
    for (i = angles.length - 2; i >= 0; i--) {
      frames.push({ at: (16 - i) / 16, ease: 'linear', pose: pose(angles[i]) });
    }
    frames[0].label = 'Big, slow circles forward';
    frames[2].key = true;                                 // near arm forward, far arm back: a clear T
    frames[8].label = 'Now backward';
    frames[8].ease = 'out';
    frames[9].ease = 'in';
    frames[frames.length - 1] = { at: 1, same: 0 };
    C.register('arm-circles', { duration: 8, focus: ['shoulders', 'back'], frames: frames });
  })();

  // ---- 6. downward-dog -----------------------------------------------------------------------------------
  (function () {
    var D = 120, SH = 3;                                  // hand-to-foot distance, shoulders pushed up
    var hand = [D, 0], ankleDog = G.ankleFlat(0);
    var arm = { to: hand, hand: 0 };
    // the V: legs locked, hip -> shoulder -> hand one straight line
    var hipDog = meet(ankleDog, LEG, hand, TORSO + SH + ARM);
    var tDog = G.angle(hipDog, hand);
    var dog = { hip: hipDog, torso: tDog, shrug: SH, head: 26, arm: arm, leg: { to: ankleDog, toe: 0 } };
    // start: all fours with the toes tucked, hips over knees, shoulders over hands
    var toeT = -76, ankleT0 = G.ankleFromToe([0, 0], toeT);
    var K = [D - 50, 4];
    var ankleT = [K[0] - Math.sqrt(B.shin * B.shin - Math.pow(ankleT0[1] - K[1], 2)), ankleT0[1]];
    var bt = kneeBody(K, [D, ARM], 0, 0);
    var table = { hip: bt.hip, torso: bt.torso, head: 8, arm: arm, leg: { to: ankleT, toe: toeT } };
    // half way: toes stay on the floor, heels rising, hips travelling up and back
    var toeM = -38, ankleM = G.ankleFromToe([20, 0], toeM);
    var hipM = G.lerp(bt.hip, hipDog, 0.5); hipM[1] += 6;
    var SM = meet(hipM, TORSO + SH * 0.5, hand, ARM);
    var mid = { hip: hipM, torso: G.angle(hipM, SM), shrug: SH * 0.5, head: 18, arm: arm, leg: { to: ankleM, toe: toeM } };
    C.register('downward-dog', {
      duration: 8, hold: true, focus: ['shoulders', 'legs', 'back'],
      frames: [
        { at: 0, label: 'Lift hips up and back', pose: table },
        { at: 0.1, ease: 'in', pose: mid },
        { at: 0.2, ease: 'out', label: 'Chest toward your feet', key: true, pose: dog },
        { at: 0.5, label: 'Heels reach for the floor', same: 2 },
        { at: 0.76, label: 'Lower back to all fours', same: 2 },
        { at: 0.84, ease: 'in', same: 1 }
      ]
    });
  })();

  // ---- 7. wrist-stretch ----------------------------------------------------------------------------------
  (function () {
    var hand = [0, 0];
    // fingers point back toward the knees (hand 180); rocking back leans the locked arms back over the wrist
    function pose(back) {
      var S = [-back, Math.sqrt(ARM * ARM - back * back)];
      var b = kneeBody(KNEE, S, 0, 0);
      return { hip: b.hip, torso: b.torso, head: 10, arm: { to: hand, hand: 180 }, leg: kneelFoot(KNEE) };
    }
    C.register('wrist-stretch', {
      duration: 5, focus: ['wrists', 'arms'],
      frames: [
        { at: 0, label: 'Fingers back, ease hips back', pose: pose(0) },
        { at: 0.4, label: 'Mild pull, no bouncing', key: true, pose: pose(24) },
        { at: 0.62, label: 'Ease forward again', same: 1 },
        { at: 0.94, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 8. doorway-chest-stretch --------------------------------------------------------------------------
  (function () {
      // The frame is the line x = 0. The raised arm is a "goal post" seen from the side: the upper arm points
    // back toward the frame (foreshortened by len), the forearm runs up along the frame. As the body steps
    // through, the arm comes round into the picture plane (len grows) and the shoulder passes the frame.
    function pose(len, hipY, torso, reach, shrug, spine, head, nearX, farX) {
      var T = G.dir(torso), F = G.dir(torso - 90);
      var Sx = B.upperArm * len, s = TORSO + shrug;
      var hip = [Sx - s * T[0] - reach * F[0], hipY];
      return { hip: hip, torso: torso, spine: spine, head: head, shrug: shrug, reach: reach,
               armNear: { a: 180, b: 90, len: len }, armFar: { a: -97, b: -88 },
               legNear: { to: [nearX, 7], toe: 0 }, legFar: { to: [farX, 7], toe: 0 } };
    }
    var start = pose(0.45, 93, 90, 0, 0, 0, 0, 20, 6);
    var step = pose(0.8, 88.5, 87, -3, -1, -0.3, -6, 50, 6);
    C.register('doorway-chest-stretch', {
      duration: 7.5, hold: true, focus: ['chest', 'shoulders'],
      props: [{ type: 'doorframe', x: 0 }],
      frames: [
        { at: 0, label: 'Forearm on frame, elbow high', pose: start },
        { at: 0.22, label: 'Step through, chest opens', key: true, pose: step },
        { at: 0.46, label: 'Shoulder down, breathe out', same: 1 },
        { at: 0.8, label: 'Step back out', same: 1 },
        { at: 0.9, same: 0 }
      ]
    });
  })();

  // ---- 9. childs-pose ------------------------------------------------------------------------------------
  (function () {
    var K = [0, 4], ankle = [-B.shin, KNEEL_ANKLE_Y];
    var hip = [-38, K[1] + Math.sqrt(B.thigh * B.thigh - 38 * 38)];   // sitting back on the heels
    var legs = { to: ankle, toe: KNEEL_TOE };
    // frame 0: kneeling tall, hands resting on the thighs
    var up = { hip: hip, torso: 90, head: 0, arm: { to: [hip[0] + 16, hip[1] + 4] }, leg: legs };
    // folded: chest on the thighs, forehead on the floor, arms long on the floor
    var torso = -5, Sh = G.shoulderFromHip(hip, torso, 2, 3);
    var fold = { hip: hip, torso: torso, spine: 0.3, head: 32, shrug: 2, reach: 3,
                 arm: { to: [Sh[0] + Math.sqrt(60 * 60 - Sh[1] * Sh[1]), 0], hand: 0 }, leg: legs };
    // half way: torso 40 degrees, hands on their way to the floor
    var mid = { hip: hip, torso: 42, spine: 0.15, head: 10, shrug: 2, reach: 3,
                arm: { to: [hip[0] + 62, 6], hand: 0 }, leg: legs };
    C.register('childs-pose', {
      duration: 8, hold: true, focus: ['back', 'shoulders'],
      frames: [
        { at: 0, label: 'Sit back on your heels', pose: up },
        { at: 0.14, label: 'Reach arms forward', pose: mid },
        { at: 0.28, label: 'Let chest sink, breathe', key: true, pose: fold },
        { at: 0.78, label: 'Roll back up slowly', same: 2 },
        { at: 0.9, same: 1 }
      ]
    });
  })();

  // ---- 10. deep-squat-hold -------------------------------------------------------------------------------
  (function () {
    var feet = { to: G.ankleFlat(0), toe: 0 };
    var stand = { hip: [0, 94], torso: 90, head: 0, arm: { to: [4, 86] }, leg: feet };
    // heels down, hips below the knees, chest up; arms reach forward as a counterweight
    var half = { hip: [-8, 58], torso: 78, head: -4, arm: { to: [62, 102] }, leg: feet };
    var deep = { hip: [-6, 23], torso: 72, spine: -0.05, head: -8, arm: { to: [72, 70] }, leg: feet };
    C.register('deep-squat-hold', {
      duration: 8, hold: true, focus: ['hips', 'legs'],
      frames: [
        { at: 0, label: 'Squat down, heels flat', pose: stand },
        { at: 0.12, pose: half },
        { at: 0.22, label: 'Chest up, knees out', key: true, pose: deep },
        { at: 0.76, label: 'Stand up tall', same: 2 },
        { at: 0.86, same: 1 }
      ]
    });
  })();

  // ---- 11. pigeon-stretch --------------------------------------------------------------------------------
  (function () {
    var HIPY = 12, hx = 0;
    // rear leg straight back along the floor, instep down; front leg folded in front of the hip, its shin
    // angled across the body so it is foreshortened (len) in the side view
    var rear = { a: 186.5, b: 186.5, toe: 200 };
    var front = { a: -8, b: 185, len: 0.72, toe: 190 };
    var hip = [hx, HIPY];
    // upright: hands on the floor beside the hips, torso tall
    var T1 = 88, S1 = G.shoulderFromHip(hip, T1, -3, 0);
    var up = { hip: hip, torso: T1, spine: -0.1, head: -4, shrug: -3, arm: { to: [S1[0] + 9, 0], hand: 0 },
               legNear: front, legFar: rear };
    // folded forward over the front shin, forearms on the floor ahead
    var T2 = 6, S2 = G.shoulderFromHip(hip, T2, 1, 2);
    var fold = { hip: hip, torso: T2, spine: 0.3, head: 24, shrug: 1, reach: 2, arm: { to: [S2[0] + Math.sqrt(61 * 61 - S2[1] * S2[1]), 0], hand: 0 },
                 legNear: front, legFar: rear };
    var T3 = 44, S3 = G.shoulderFromHip(hip, T3, -1, 1);
    var mid = { hip: hip, torso: T3, spine: 0.1, head: 6, shrug: -1, reach: 1, arm: { to: [S3[0] + 30, 0], hand: 0 },
                legNear: front, legFar: rear };
    C.register('pigeon-stretch', {
      duration: 8, hold: true, focus: ['hips', 'back'],
      frames: [
        { at: 0, label: 'Hips square, chest tall', key: true, pose: up },
        { at: 0.18, label: 'Walk hands forward, fold', pose: mid },
        { at: 0.3, pose: fold },
        { at: 0.52, label: 'Let your hip sink', same: 2 },
        { at: 0.72, label: 'Roll back up slowly', same: 2 },
        { at: 0.82, same: 1 }
      ]
    });
  })();

  // ---- 12. thread-the-needle -----------------------------------------------------------------------------
  (function () {
    var hand = [0, 0];
    var S0 = [0, ARM], b0 = kneeBody(KNEE, S0, 0, 0);
    var legs = kneelFoot(KNEE);
    var base = { hip: b0.hip, torso: b0.torso, head: 6, arm: { to: hand, hand: 0 }, leg: legs };
    // the threading arm (near) slides under the body, palm up; the shoulder drops, the upper back turns
    var hip = b0.hip, torso = -14, Sh = G.shoulderFromHip(hip, torso, -2, 2);
    var thread = { hip: hip, torso: torso, spine: -0.25, head: 40, shrug: -2, reach: 2,
                   armNear: { to: [Sh[0] - 22, 2], hand: 180, len: 0.64 }, armFar: { to: hand, hand: 0 },
                   leg: legs };
    var half = { hip: hip, torso: -2, spine: -0.1, head: 20, shrug: -1, reach: 1,
                 armNear: { to: [-3, 1], hand: 180, len: 0.8 }, armFar: { to: hand, hand: 0 }, leg: legs };
    var start = { hip: base.hip, torso: base.torso, head: base.head, armNear: { to: hand, hand: 0, len: 1 },
                  armFar: { to: hand, hand: 0 }, leg: legs };
    C.register('thread-the-needle', {
      duration: 6, focus: ['back', 'shoulders'],
      frames: [
        { at: 0, label: 'Slide arm under, palm up', pose: start },
        { at: 0.22, pose: half },
        { at: 0.4, label: 'Shoulder down, breathe', key: true, pose: thread },
        { at: 0.58, label: 'Return slowly', same: 2 },
        { at: 0.74, same: 1 },
        { at: 0.9, same: 0 }
      ]
    });
  })();

  // ---- 13. easy-walk -------------------------------------------------------------------------------------
  (function () {
    // A walk on the spot (treadmill style): the stance foot slides back under the hips. Four frames:
    // A near heel strike / far toe-off, B near mid-stance / far passing, C far heel strike / near toe-off,
    // D far mid-stance / near passing.
    var strikeAnkle = [27, 8.05], strike = { to: strikeAnkle, toe: 15 };
    var flat = { to: [-2, 7], toe: 0 };
    var off = { to: G.ankleFromToe([-32, 0], -40), toe: -40 };
    var pass = { to: [-4, 26], toe: -25 };
    var back = { a: -115, b: -118 }, fwd = { a: -62, b: -30 }, side = { a: -92, b: -78 };
    function pose(hipY, near, far, an, af) {
      return { hip: [0, hipY], torso: 89, head: 0, armNear: an, armFar: af, legNear: near, legFar: far };
    }
    C.register('easy-walk', {
      duration: 3.6, focus: ['legs', 'hips'],
      frames: [
        { at: 0, ease: 'linear', label: 'Easy pace, arms swinging', key: true, pose: pose(91, strike, off, back, fwd) },
        { at: 0.25, ease: 'linear', pose: pose(93.3, flat, pass, side, side) },
        { at: 0.5, ease: 'linear', pose: pose(91, off, strike, fwd, back) },
        { at: 0.75, ease: 'linear', pose: pose(93.3, pass, flat, side, side) }
      ]
    });
  })();
})();
