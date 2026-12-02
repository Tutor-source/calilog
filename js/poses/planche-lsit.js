/*
 * js/poses/planche-lsit.js  ->  registers 9 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 *   support-hold  one-leg-l-sit  l-sit  v-sit  frog-stand  tuck-planche  advanced-tuck-planche
 *   straddle-planche  full-planche
 *
 * Conventions: see the header of js/poses/reference.js. Requires js/figure-core.js to be loaded first.
 * Hands are planted exactly (parallette handle, bar centre or the floor) in every frame; arms are placed
 * exactly 62 from the shoulder (locked) wherever the cue says "lock". All legs are FK (angles) so the near
 * and far leg can differ; legFK() converts a planted foot into the equivalent FK angles.
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;                  // 62: shoulder to grip, arm locked
  var LEG = B.thigh + B.shin;                        // 87: hip to ankle, leg locked

  // ---- helpers -------------------------------------------------------------------------------------------
  function solve(f, lo, hi) {
    var flo = f(lo);
    for (var i = 0; i < 60; i++) {
      var m = (lo + hi) / 2, fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return (lo + hi) / 2;
  }
  function hipAt(S, torso, shrug, reach) { return G.hipFromShoulder(S, torso, shrug || 0, reach || 0); }
  // shoulder for locked arms: palm at hand, shoulder "lean" in front of it, exactly 62 away
  function shoulderOver(hand, lean) { return [hand[0] + lean, hand[1] + Math.sqrt(ARM * ARM - lean * lean)]; }
  // FK angles of a planted leg (IK solved once, here): the foot goes to ankle, with foot angle toe
  function legFK(hip, ankle, toe) {
    var r = G.ik(hip, ankle, B.thigh, B.shin, 1);
    return { a: G.angle(hip, r.mid), b: G.angle(r.mid, r.end), toe: toe };
  }
  // a leg given by its thigh and shin angles (pointed toes when toe is omitted: along the shin)
  function leg(a, b, toe, len) {
    var L = { a: a, b: b, toe: toe === undefined ? b : toe };
    if (len !== undefined) L.len = len;
    return L;
  }
  // a straight body on its toes (head toward +x): tip = toe tip on the floor, toe = foot angle, deg = body angle
  function line(tip, toe, deg, o) {
    o = o || {};
    var ankle = G.ankleFromToe(tip, toe);
    var hip = G.polar(ankle, deg, LEG);
    return { hip: hip, torso: deg, ankle: ankle, toe: toe,
             shoulder: G.shoulderFromHip(hip, deg, o.shrug || 0, o.reach || 0) };
  }
  // straight-arm plank on the toes with the shoulder "lean" in front of the hand; returns line() parts + tip
  function plank(hand, toe, o) {
    o = o || {};
    var lean = o.lean || 0, up = Math.sqrt(ARM * ARM - lean * lean);
    var deg = solve(function (d) { return line([0, 0], toe, d, o).shoulder[1] - (hand[1] + up); }, 0, 45);
    var tip = [hand[0] + lean - line([0, 0], toe, deg, o).shoulder[0], 0];
    var b = line(tip, toe, deg, o);
    b.tip = tip;
    return b;
  }
  // ---- 1. support-hold -----------------------------------------------------------------------------------
  (function () {
    var BAR = [0, 108];                                   // parallel bars / dip bars seen end-on
    var S = G.polar(BAR, 90, ARM);                        // locked arms, shoulders over the hands
    function legs(a) { return leg(a, a); }
    function pose(shrug, head, legDeg) {
      return { hip: hipAt(S, 90, shrug), torso: 90, shrug: shrug, head: head,
               arm: { to: BAR, hand: 0 }, leg: legs(legDeg) };
    }
    C.register('support-hold', {
      duration: 7, hold: true, focus: ['shoulders', 'arms', 'core'],
      props: [{ type: 'bar', at: BAR }],
      guides: [{ type: 'arrow', from: [24, 188], to: [24, 166] }],
      frames: [
        { at: 0, label: 'Lock your elbows', pose: pose(6, 0, -86) },
        { at: 0.2, label: 'Push shoulders down', key: true, pose: pose(-5, -4, -80) },
        { at: 0.45, label: 'Legs still, look ahead', same: 1 },
        { at: 0.84, label: 'Relax and step down', same: 0 }
      ]
    });
  })();

  // ---- parallette L-sit family ---------------------------------------------------------------------------
  var H = [0, 20];                                        // the parallette handle
  var PARA = [{ type: 'parallettes', x: H[0], h: H[1] }];
  var SIT_S = shoulderOver(H, 0);                         // shoulders over the hands
  // support pose: hips under the shoulders, a little lean back, legs given
  function sitPose(S, torso, shrug, head, legs, extra) {
    var p = { hip: hipAt(S, torso, shrug), torso: torso, shrug: shrug, head: head, arm: { to: H, hand: 0 } };
    for (var k in legs) p[k] = legs[k];
    if (extra) for (var e in extra) p[e] = extra[e];
    return p;
  }
  // heels on the floor, legs straight: the thigh angle that puts the (flexed) heel at y = 0
  function heelsDown(hip) {
    function heelY(d) { return G.foot(G.polar(hip, d, LEG), d + 90).heel[1]; }
    var d = solve(heelY, -80, 0);
    return leg(d, d, d + 90);
  }
  // tucked legs from the hip: thigh up toward the chest, shin hanging
  function tuckLeg(thigh, shin, toe) { return leg(thigh, shin, toe); }

  // ---- 2. one-leg-l-sit ----------------------------------------------------------------------------------
  (function () {
    var t0 = 92, sh0 = 4;
    var hip0 = hipAt(SIT_S, t0, sh0);
    var down = legFK(hip0, G.ankleFlat(52), 0);
    var tuckN = tuckLeg(52, -95, -80), tuckF = tuckLeg(60, -92, -80);
    C.register('one-leg-l-sit', {
      duration: 8, hold: true, focus: ['core', 'legs', 'shoulders', 'arms'],
      props: PARA,
      frames: [
        { at: 0, label: 'Lock arms, press down',
          pose: sitPose(SIT_S, t0, sh0, 0, { legNear: down, legFar: down }) },
        { at: 0.1, pose: sitPose(SIT_S, 90, -5, 0, { legNear: tuckN, legFar: tuckF }, { spine: 0.4 }) },
        { at: 0.2, label: 'Tuck, then kick one leg out',
          pose: sitPose(SIT_S, 92, -5, -2, { legNear: tuckN, legFar: tuckF }, { spine: 0.4 }) },
        { at: 0.38, label: 'Straight leg level, hold', key: true,
          pose: sitPose(SIT_S, 94, -5, -5, { legNear: leg(0, 0), legFar: tuckF }, { spine: 0.1 }) },
        { at: 0.8, label: 'Tuck, swap legs next set', same: 3 },
        { at: 0.9, same: 2 }
      ]
    });
  })();

  // ---- 3. l-sit ------------------------------------------------------------------------------------------
  (function () {
    var hip0 = hipAt(SIT_S, 92, 3);
    var down = heelsDown(hip0);
    var legsDown = { legNear: down, legFar: down };
    var hold = sitPose(SIT_S, 94, -5, -5, { legNear: leg(0, 0), legFar: leg(0, 0) });
    C.register('l-sit', {
      duration: 7, hold: true, focus: ['core', 'legs', 'shoulders', 'arms'],
      props: PARA,
      guides: [{ type: 'label', at: [50, 60], text: 'toes pointed, legs level' }],
      frames: [
        { at: 0, label: 'Lock arms, press down', pose: sitPose(SIT_S, 92, 3, 0, legsDown) },
        { at: 0.14, label: 'Lift legs level with hips',
          pose: sitPose(SIT_S, 93, -5, -3, { legNear: leg(-8, -8, -20), legFar: leg(-8, -8, -20) }) },
        { at: 0.3, key: true, label: 'Hold, chest up', pose: hold },
        { at: 0.82, label: 'Lower with control', same: 2 }
      ]
    });
  })();

  // ---- 4. v-sit ------------------------------------------------------------------------------------------
  (function () {
    var Sv = G.polar(H, 99, ARM);                         // arms locked, pushing a little back
    var lsit = sitPose(SIT_S, 94, -5, -5, { legNear: leg(0, 0), legFar: leg(0, 0) });
    var hipsFwd = sitPose(G.polar(H, 96, ARM), 106, -6, 8, { legNear: leg(0, 0), legFar: leg(0, 0) });
    var vee = sitPose(Sv, 116, -6, 18, { legNear: leg(40, 40), legFar: leg(36, 36) });
    C.register('v-sit', {
      duration: 8, hold: true, focus: ['core', 'legs', 'shoulders', 'arms'],
      props: PARA,
      frames: [
        { at: 0, label: 'Start in a strong L-sit', pose: lsit },
        { at: 0.14, label: 'Hips forward, lean back', pose: hipsFwd },
        { at: 0.32, label: 'Lift straight legs, hold', key: true, pose: vee },
        { at: 0.8, label: 'Lower to the L-sit', same: 1 },
        { at: 0.92, same: 0 }
      ]
    });
  })();

  // ---- floor-planche family: shared pose parameters ------------------------------------------------------
  var HAND = [0, 0];
  // P = { S: shoulder, torso, shrug, reach, spine, head }; the hip follows from the shoulder
  function mixP(p, q, k) {
    function m(a, b) { return a + (b - a) * k; }
    return { S: G.lerp(p.S, q.S, k), torso: m(p.torso, q.torso), shrug: m(p.shrug, q.shrug),
             reach: m(p.reach, q.reach), spine: m(p.spine, q.spine), head: m(p.head, q.head) };
  }
  function hipOf(P) { return hipAt(P.S, P.torso, P.shrug, P.reach); }
  function plPose(P, legs) {
    return { hip: hipOf(P), torso: P.torso, shrug: P.shrug, reach: P.reach, spine: P.spine, head: P.head,
             arm: { to: HAND, hand: 0 }, leg: legs };
  }
  // feet planted on the toes: toe tip at tip, foot angle toe (the ankle is solved from them)
  function planted(P, tip, toe) { return legFK(hipOf(P), G.ankleFromToe(tip, toe), toe); }
  function mk(S, torso, shrug, reach, spine, head) {
    return { S: S, torso: torso, shrug: shrug, reach: reach, spine: spine, head: head };
  }

  // ---- 5. frog-stand -------------------------------------------------------------------------------------
  (function () {
    var sq = mk([4, 57], 48, 0, 0, 0.2, -10);
    var tip = [-9, 0];                                     // toe tip of the flat squat foot, stays planted
    var flat = legFK(hipOf(sq), G.ankleFlat(-24), 0);
    var toes = mk([9, 54], 28, 0, 2, 0.4, -30);
    var roll = mixP(sq, toes, 0.5);
    var held = mk([12, 52], -20, 0, 3, 0.6, -55);
    var K = [-6, 41];                                      // knee, resting on the back of the upper arm
    var hold = leg(G.angle(hipOf(held), K), -210, -210);   // shin folded back to the glutes
    C.register('frog-stand', {
      duration: 8, hold: true, focus: ['shoulders', 'wrists', 'core', 'arms'],
      guides: [{ type: 'label', at: [30, 100], text: 'look past your hands' }],
      frames: [
        { at: 0, label: 'Squat, hands on floor', pose: plPose(sq, flat) },
        { at: 0.05, ease: 'in', pose: plPose(roll, planted(roll, tip, -27)) },
        { at: 0.1, ease: 'out', label: 'Knees on arms, tip forward', pose: plPose(toes, planted(toes, tip, -55)) },
        { at: 0.22, ease: 'out', label: 'Feet float, eyes ahead', key: true, pose: plPose(held, hold) },
        { at: 0.78, label: 'Lower your feet gently', same: 3 },
        { at: 0.88, ease: 'in', same: 2 },
        { at: 0.94, ease: 'out', same: 1 }
      ]
    });
  })();

  // ---- 6. tuck-planche -----------------------------------------------------------------------------------
  var TUCK = mk(shoulderOver(HAND, 15), 0, 1, 4, 0.8, -22);
  var TUCK_LEGS = leg(-22, -190, -190);
  (function () {
    var sq = mk(shoulderOver(HAND, 5), 44, 0, 0, 0.3, -10);
    var tip = [-11, 0];
    var flat = legFK(hipOf(sq), G.ankleFlat(-26), 0);
    var ln = mk(shoulderOver(HAND, 11), 20, 1, 4, 0.5, -20);
    var roll = mixP(sq, ln, 0.5);
    C.register('tuck-planche', {
      duration: 8, hold: true, focus: ['shoulders', 'core', 'arms', 'wrists'],
      guides: [{ type: 'vline', x: 0, y0: 0, y1: 90, label: 'shoulders past hands' }],
      frames: [
        { at: 0, label: 'Squat, lock your arms', pose: plPose(sq, flat) },
        { at: 0.05, ease: 'in', pose: plPose(roll, planted(roll, tip, -27)) },
        { at: 0.1, ease: 'out', label: 'Lean until feet leave floor', pose: plPose(ln, planted(ln, tip, -55)) },
        { at: 0.22, ease: 'out', label: 'Knees tight, back rounded', key: true, pose: plPose(TUCK, TUCK_LEGS) },
        { at: 0.8, label: 'Lower with control', same: 3 },
        { at: 0.88, ease: 'in', same: 2 },
        { at: 0.94, ease: 'out', same: 1 }
      ]
    });
  })();

  // ---- 7. advanced-tuck-planche --------------------------------------------------------------------------
  (function () {
    var adv = mk(shoulderOver(HAND, 23), 0, 0, 4, 0, -30);
    var mid = mk(shoulderOver(HAND, 19), -1, 0.5, 4, 0.4, -26);
    C.register('advanced-tuck-planche', {
      duration: 8, hold: true, focus: ['shoulders', 'core', 'back', 'arms'],
      frames: [
        { at: 0, label: 'Start in a tuck planche', pose: plPose(TUCK, TUCK_LEGS) },
        { at: 0.1, label: 'Flatten back, knees back', pose: plPose(mid, leg(-55, -196, -196)) },
        { at: 0.22, label: 'Hold, push the floor away', key: true, pose: plPose(adv, leg(-80, -190, -190)) },
        { at: 0.8, label: 'Knees back in', same: 1 },
        { at: 0.9, same: 0 }
      ]
    });
  })();

  // ---- 8 and 9: straight-body planches -------------------------------------------------------------------
  // frame 0 of both: a plank on the toes, shoulders already ahead of the hands, arms locked
  function leanStart(lean) {
    var b = plank(HAND, -55, { reach: 2, lean: lean });
    return { b: b, pose: { hip: b.hip, torso: b.torso, spine: 0.1, reach: 2, head: 4,
                           arm: { to: HAND, hand: 0 }, leg: leg(b.torso + 180, b.torso + 180, b.toe) } };
  }
  function bodyAt(lean, torso, reach, spine, head, legNear, legFar) {
    var S = shoulderOver(HAND, lean);
    return { hip: hipAt(S, torso, 0, reach), torso: torso, spine: spine, reach: reach, head: head,
             arm: { to: HAND, hand: 0 }, legNear: legNear, legFar: legFar };
  }

  (function () {
    var st = leanStart(18);
    var mid = bodyAt(24, 8, 4, 0.2, -4, leg(192, 192, -168, 0.88), leg(184, 184, -176, 0.84));
    var hold = bodyAt(28, -1, 4, 0.12, -8, leg(186, 186, -174, 0.72), leg(174, 174, -186, 0.64));
    C.register('straddle-planche', {
      duration: 8, hold: true, focus: ['shoulders', 'core', 'arms', 'legs'],
      guides: [{ type: 'vline', x: 0, y0: 0, y1: 104, label: 'shoulders past hands' },
               { type: 'label', at: [-132, 92], text: 'legs wide apart' }],
      frames: [
        { at: 0, ease: 'out', label: 'Lean past your hands', pose: st.pose },
        { at: 0.1, ease: 'in', label: 'Open legs wide, lift',  pose: mid },
        { at: 0.22, ease: 'out', label: 'Hips level, hold', key: true, pose: hold },
        { at: 0.8, label: 'Lower with control', same: 2 },
        { at: 0.9, ease: 'in', same: 1 }
      ]
    });
  })();

  (function () {
    var st = leanStart(24);
    var mid = bodyAt(30, 8, 3, 0.15, -4, leg(188, 188, -172), leg(188, 188, -172));
    var hold = bodyAt(34, -1, 3, 0.1, -8, leg(179, 179, -181), leg(179, 179, -181));
    C.register('full-planche', {
      duration: 8, hold: true, focus: ['shoulders', 'core', 'arms', 'legs'],
      guides: [{ type: 'vline', x: 0, y0: 0, y1: 104, label: 'shoulders past hands' }],
      frames: [
        { at: 0, ease: 'out', label: 'Lean far past your hands', pose: st.pose },
        { at: 0.1, ease: 'in', label: 'Legs together, lift', pose: mid },
        { at: 0.22, ease: 'out', label: 'One flat line, hold', key: true, pose: hold },
        { at: 0.8, label: 'Lower with control', same: 2 },
        { at: 0.9, ease: 'in', same: 1 }
      ]
    });
  })();
})();
