/*
 * js/poses/press.js  ->  registers 10 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 * Pressing, inversions and push-up variations. Follows the conventions of js/poses/reference.js; pose
 * format and API: the header of js/figure-core.js. Requires js/figure-core.js to be loaded first.
 *
 *   elevated-pike-push-up  wall-hspu-negative  wall-hspu  wall-walk  wall-handstand-hold
 *   freestanding-handstand  diamond-push-up  feet-elevated-push-up  dip  pseudo-planche-push-up
 *
 * Inverted figures face -x (the figure is never mirrored): chest-to-wall puts the wall on the LEFT of the
 * figure (side 'left'), back-to-wall puts it on the RIGHT (side 'right'). Helpers are local to this file.
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;                  // 62: shoulder to grip, arm locked
  var LEG = B.thigh + B.shin;                        // 87: hip to ankle, leg locked
  var SEAT = 45;                                     // chair seat height

  // ---- small solvers (copied from reference.js) ----------------------------------------------------------
  function solve(f, lo, hi) {
    var flo = f(lo);
    for (var i = 0; i < 60; i++) {
      var m = (lo + hi) / 2, fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return (lo + hi) / 2;
  }
  // a straight body on its toes. tip = toe tip on the support, toe = foot angle, deg = body angle
  function line(tip, toe, deg, o) {
    o = o || {};
    var ankle = G.ankleFromToe(tip, toe);
    var hip = G.polar(ankle, deg, LEG);
    return { hip: hip, torso: deg, ankle: ankle, toe: toe,
             shoulder: G.shoulderFromHip(hip, deg, o.shrug || 0, o.reach || 0) };
  }
  // a straight-arm plank on a support of height supY (0 = floor): palm at hand, arm exactly locked with the
  // shoulder o.lean in front of the hand; returns line() parts plus tip (the toe tip on the support)
  function plankOn(hand, toe, supY, o) {
    o = o || {};
    var lean = o.lean || 0, up = Math.sqrt(ARM * ARM - lean * lean);
    var deg = solve(function (d) { return line([0, supY], toe, d, o).shoulder[1] - (hand[1] + up); }, -45, 45);
    var tip = [hand[0] + lean - line([0, supY], toe, deg, o).shoulder[0], supY];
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
  function hipAt(S, torso, shrug, reach) { return G.hipFromShoulder(S, torso, shrug || 0, reach || 0); }
  function mix(a, b, k) { return a + (b - a) * k; }

  // ---- 1. elevated-pike-push-up --------------------------------------------------------------------------
  (function () {
    var SH = 4, hand = [0, 0];
    var S = [3, Math.sqrt(ARM * ARM - 9)];
    var topT = -80;
    var topHip = hipAt(S, topT, SH);                       // hips almost over the shoulders
    // straight legs from the hip down to the chair, foot square to the shin, toe tip on the seat
    function footFor(legDeg) {
      var ankle = G.polar(topHip, legDeg, LEG), toe = legDeg + 90;
      return { ankle: ankle, toe: toe, tip: G.foot(ankle, toe).toe };
    }
    var ld = solve(function (d) { return footFor(d).tip[1] - SEAT; }, -175, -95);
    var ft = footFor(ld);
    var legs = { to: ft.ankle, toe: ft.toe };
    var chair = { type: 'chair', x: ft.tip[0] - 30, w: 42, h: SEAT, back: 'left' };
    // bottom: the crown just above the floor IN FRONT of the hands; the straight legs keep the hips high
    var HEADB = -12, crown = [hand[0] + 26, 3];
    function hipFor(t) {
      var chest = G.polar(crown, t - HEADB + 180, B.neck + 2 * B.headR);
      return G.polar(chest, t + 180, B.torso);
    }
    var tb = solve(function (t) { return G.dist(hipFor(t), ft.ankle) - LEG; }, -89, -45);
    var bot = { hip: hipFor(tb), torso: tb };
    function pose(hip, torso, shrug, head, len) {
      return { hip: hip, torso: torso, shrug: shrug, head: head, arm: { to: hand, hand: 0, len: len }, leg: legs };
    }
    C.register('elevated-pike-push-up', {
      duration: 4.5, focus: ['shoulders', 'arms'],
      props: [chair],
      frames: [
        { at: 0, label: 'Head to floor, hips high', pose: pose(topHip, topT, SH, 0, 1) },
        { at: 0.5, label: 'Press up, arms locked', key: true, pose: pose(bot.hip, bot.torso, 1, HEADB, 0.86) },
        { at: 0.56, same: 1 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- back-to-wall handstand push-up family ---------------------------------------------------------------
  // The wall is on the figure's RIGHT (the figure faces -x). Hands at [0, 0] with the fingers forward (hand
  // 180), soles flat on the wall (foot angle 90), so the feet slide down the wall as the body lowers.
  var WALL_B = 20;                                       // wall surface x, a hand-length behind the hands
  function hspuPath(crownY) {
    // top: locked out, shoulders pushed tall; bottom: crown at crownY in front of the hands
    var top = { S: [0, ARM], torso: -88, shrug: 7, reach: 0, head: 0, spine: -0.25, len: 1 };
    var xc = -20, headDeg = -90;
    var bt = -97;
    var chest = [xc, crownY + B.neck + 2 * B.headR];
    var shrugB = 0, reachB = 3;
    var hipB = G.polar(chest, bt + 180, B.torso);
    var bot = { S: G.shoulderFromHip(hipB, bt, shrugB, reachB), torso: bt, shrug: shrugB, reach: reachB,
                head: bt - headDeg, spine: -0.1, len: 0.9 };
    function at(s) {
      var lenS = s < 0.25 ? 1 : mix(1, 0.9, (s - 0.25) / 0.75);
      var p = {
        S: [mix(top.S[0], bot.S[0], s), mix(top.S[1], bot.S[1], s)],
        torso: mix(top.torso, bot.torso, s), shrug: mix(top.shrug, bot.shrug, s),
        reach: mix(top.reach, bot.reach, s), head: mix(top.head, bot.head, s),
        spine: mix(top.spine, bot.spine, s), len: lenS
      };
      var hip = hipAt(p.S, p.torso, p.shrug, p.reach);
      var ax = WALL_B - B.ankleH;                          // ankle x for a foot standing flat on the wall
      var ankle = [ax, hip[1] + Math.sqrt(LEG * LEG - (ax - hip[0]) * (ax - hip[0]))];
      return { hip: hip, torso: p.torso, spine: p.spine, head: p.head, shrug: p.shrug, reach: p.reach,
               arm: { to: [0, 0], hand: 180, bend: 1, len: p.len }, leg: { to: ankle, toe: 90 } };
    }
    return at;
  }

  (function () {
    var at = hspuPath(4);
    var wall = { type: 'wall', x: WALL_B, side: 'right' };
    // the reset the cue asks for (no press back up): from the bottom, bend at the hips and step the feet down
    // in front of the hands, push the arms straight into a pike, then kick back up to the wall
    var bot = at(1);
    var S0 = G.shoulderFromHip(bot.hip, bot.torso, bot.shrug, bot.reach);
    var arm = function (len) { return { to: [0, 0], hand: 180, bend: 1, len: len }; };
    // the pike after the step-down: arms locked, shoulders a little past the hands, the feet planted so the
    // near leg is nearly straight and the far foot half a step further out
    var pikeT = -30, pikeS = [5, Math.sqrt(ARM * ARM - 25)], pikeHip = hipAt(pikeS, pikeT, 0, 0);
    var PN = G.ankleFlat(pikeHip[0] - Math.sqrt(85 * 85 - Math.pow(pikeHip[1] - 7, 2)));
    var PF = G.ankleFlat(PN[0] - 5);
    // hip at angle torso from the shoulder S, the feet planted (soft knees where the foot is near)
    function down(S, torso, shrug, reach, head, len, spine) {
      var hip = hipAt(S, torso, shrug, reach);
      return { hip: hip, torso: torso, shrug: shrug, reach: reach, head: head, spine: spine, arm: arm(len),
               legNear: { to: PN, toe: 360 }, legFar: { to: PF, toe: 360 } };
    }
    // fold: shoulders and head stay low, the hips swing away from the wall, the legs come over
    var foldT = -82, foldHip = hipAt(S0, foldT, 0, 3);
    var fold = { hip: foldHip, torso: foldT, shrug: 0, reach: 3, head: 10, spine: 0.2, arm: arm(0.9),
                 legNear: { to: G.polar(foldHip, 172, 85), toe: 225 }, legFar: { to: G.polar(foldHip, 164, 86), toe: 215 } };
    var land = down(S0, -68, 0, 3, 24, 0.9, 0.2);
    var pike = down(pikeS, pikeT, 0, 0, 8, 1, 0.1);
    // kick: the far leg swings up, the near leg pushes off (like freestanding-handstand's entry)
    function kick(lean, torso, shrug, near, far) {
      var S = [lean, Math.sqrt(ARM * ARM - lean * lean)];
      var hip = hipAt(S, torso, shrug);
      return { hip: hip, torso: torso, shrug: shrug, reach: 0, head: 0, spine: 0.05, arm: arm(1),
               legNear: near ? { to: G.polar(hip, near[0], near[1]), toe: near[2] } : { to: PN, toe: 360 },
               legFar: { to: G.polar(hip, far[0], far[1]), toe: far[2] } };
    }
    var k0 = kick(5, pikeT, 0, null, [200, 87, 200]);
    var k1 = kick(3, -58, 2, [215, 84, 220], [140, 87, 140]);
    var k2 = kick(1, -80, 5, [120, 87, 120], [95, 87, 95]);
    C.register('wall-hspu-negative', {
      duration: 11, focus: ['shoulders', 'arms', 'core'],
      props: [wall],
      frames: [
        { at: 0, label: 'Lower as slowly as you can', pose: at(0) },
        { at: 0.03, same: 0 },
        { at: 0.16, ease: 'in', pose: at(0.25) },
        { at: 0.28, ease: 'linear', pose: at(0.5) },
        { at: 0.4, ease: 'linear', pose: at(0.75) },
        { at: 0.52, ease: 'out', label: 'Head and hands: a triangle', key: true, pose: bot },
        { at: 0.57, label: 'Bend hips, step down', same: 5 },
        { at: 0.64, pose: fold },
        { at: 0.7, pose: land },
        { at: 0.76, pose: pike },
        { at: 0.82, label: 'Kick back up to the wall', pose: k0 },
        { at: 0.87, pose: k1 },
        { at: 0.92, pose: k2 },
        { at: 1, same: 0 }
      ]
    });
  })();

  (function () {
    var at = hspuPath(1);
    var wall = { type: 'wall', x: WALL_B, side: 'right' };
    C.register('wall-hspu', {
      duration: 5, focus: ['shoulders', 'arms', 'core'],
      props: [wall],
      frames: [
        { at: 0, label: 'Head down in front of hands', pose: at(0) },
        { at: 0.04, same: 0 },
        { at: 0.28, ease: 'in', pose: at(0.4) },
        { at: 0.5, ease: 'out', label: 'Press the floor away', key: true, pose: at(1) },
        { at: 0.54, same: 3 },
        { at: 0.68, ease: 'in', pose: at(0.4) },
        { at: 0.82, ease: 'out', label: 'Lock out, push tall', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- chest-to-wall family: wall-walk, wall-handstand-hold ------------------------------------------------
  // The wall is on the figure's LEFT (surface at x = 0, solid side 'left'); the figure faces -x.
  var WALL_TIP = 1;                                      // toe tips rest 1 unit off the wall surface
  var HAND_GAP = 16;                                     // grip point to the wall in the handstand
  // a straight handstand over hands at [hx, 0], tilted by delta degrees (positive = feet toward -x)
  function stack(hx, delta, shrug) {
    var S = G.rotate([hx, ARM], delta, [hx, 0]);
    var torso = -90 + delta;
    var hip = hipAt(S, torso, shrug);
    return { hip: hip, torso: torso, shrug: shrug, ankle: G.polar(hip, 90 + delta, LEG), leg: 90 + delta };
  }
  // chest-to-wall hold: the toes (foot angle toeH) just touch the wall, solved from the tilt
  var TOE_H = -210;
  var hold = (function () {
    var fo = G.foot([0, 0], TOE_H).toe;                    // toe tip relative to the ankle
    var d = solve(function (dl) { return stack(HAND_GAP, dl, 7).ankle[0] + fo[0] - WALL_TIP; }, 0, 8);
    var st = stack(HAND_GAP, d, 7);
    st.delta = d;
    return st;
  })();
  function holdPose(extra) {
    var o = {
      hip: hold.hip, torso: hold.torso, shrug: hold.shrug, spine: 0.05, head: 0,
      arm: { to: [HAND_GAP, 0], hand: 180 }, leg: { to: hold.ankle, toe: TOE_H }
    };
    for (var k in extra) o[k] = extra[k];
    return o;
  }

  // one stage of the wall walk: feet at height yc on the wall, hands at hx; the hips pike up between them
  function wallStage(p) {
    var A = G.ankleFromToe([WALL_TIP, p.yc], p.toe);
    var lean = p.lean == null ? 3 : p.lean;
    var sy = Math.sqrt(ARM * ARM - lean * lean);
    var hx = p.hx;
    var tl = B.torso + (p.shrug || 0);
    if (p.straight) hx = A[0] + Math.sqrt(Math.pow(tl + LEG, 2) - Math.pow(sy - A[1], 2)) - lean;
    // hips straight above the shoulders (torso vertical), legs locked from there to the wall
    if (p.stacked) hx = A[0] + Math.sqrt(LEG * LEG - Math.pow(sy + tl - A[1], 2)) - lean;
    var S = [hx + lean, sy];
    var hip = meet(A, LEG, S, tl);
    return { A: A, S: S, hip: hip, torso: G.angle(hip, S), hx: hx, toe: p.toe, shrug: p.shrug || 0 };
  }
  function wallPose(st, o) {
    o = o || {};
    var dh = o.dh || 0, dy = o.dy || 0;
    // the foot that is further from the hip than the other would be out of reach: the other one steps
    var step = st.A[1] > st.hip[1] ? -dy : dy;
    var A2 = [st.A[0], st.A[1] + step];
    var near = o.nearLeads, hn = near ? st.hx - dh : st.hx + dh, hf = near ? st.hx + dh : st.hx - dh;
    return {
      hip: st.hip, torso: st.torso, spine: o.spine || 0, shrug: st.shrug, head: o.head || 0,
      armNear: { to: [hn, 0], hand: 180 }, armFar: { to: [hf, 0], hand: 180 },
      legNear: { to: near ? st.A : A2, toe: st.toe }, legFar: { to: near ? A2 : st.A, toe: st.toe }
    };
  }
  var WALK = [
    { yc: 0, toe: -90, straight: true },
    { yc: 35, toe: -93, hx: 110 },
    { yc: 80, toe: -100, stacked: true, shrug: 1 },
    { yc: 138, toe: -112, stacked: true, shrug: 3 },
    { yc: 172, toe: -135, stacked: true, shrug: 5 },
    { yc: 205, toe: -175, stacked: true, shrug: 6 }
  ].map(wallStage);

  (function () {
    var wall = { type: 'wall', x: 0, side: 'left' };
    var s4 = holdPose({});
    C.register('wall-walk', {
      duration: 11, focus: ['shoulders', 'core', 'arms'],
      props: [wall],
      frames: [
        { at: 0, label: 'Walk feet up, hands in', pose: wallPose(WALK[0], { dh: 0 }) },
        { at: 0.09, pose: wallPose(WALK[1], { dh: 3, dy: 4, nearLeads: false }) },
        { at: 0.18, pose: wallPose(WALK[2], { dh: 3, dy: 4, nearLeads: true }) },
        { at: 0.27, key: true, pose: wallPose(WALK[3], { dh: 3, dy: 4, nearLeads: false }) },
        { at: 0.36, pose: wallPose(WALK[4], { dh: 3, dy: 4, nearLeads: true }) },
        { at: 0.44, pose: wallPose(WALK[5], { dh: 2, dy: 0, nearLeads: false }) },
        { at: 0.52, label: 'Arms locked, push tall', pose: s4 },
        { at: 0.6, same: 6 },
        { at: 0.68, label: 'Walk back out slowly', same: 5 },
        { at: 0.75, same: 4 },
        { at: 0.82, same: 3 },
        { at: 0.88, same: 2 },
        { at: 0.94, same: 1 }
      ]
    });
  })();

  (function () {
    var wall = { type: 'wall', x: 0, side: 'left' };
    C.register('wall-handstand-hold', {
      duration: 7, hold: true, focus: ['shoulders', 'back', 'core', 'wrists'],
      props: [wall],
      guides: [{ type: 'vline', x: HAND_GAP, y0: 0, y1: 236, label: 'one straight line' }],
      frames: [
        { at: 0, label: 'Walk up, toes on the wall', pose: wallPose(WALK[5], { dh: 0 }) },
        { at: 0.2, label: 'Push tall, glutes tight', key: true, pose: holdPose({}) },
        { at: 0.82, label: 'Walk down with control', same: 1 }
      ]
    });
  })();

  // ---- freestanding-handstand ------------------------------------------------------------------------------
  (function () {
    var hand = [0, 0];
    function entry(lean, torso, shrug, near, far, head) {
      var S = [lean, Math.sqrt(ARM * ARM - lean * lean)];
      var hip = hipAt(S, torso, shrug);
      return { hip: hip, torso: torso, shrug: shrug, head: head, spine: 0.05, arm: { to: hand, hand: 180 },
               legNear: near ? { to: G.polar(hip, near[0], near[1]), toe: near[2] } : { to: G.ankleFlat(hip[0] - 14), toe: 360 },
               legFar: { to: G.polar(hip, far[0], far[1]), toe: far[2] } };
    }
    function sway(delta) {
      var st = stack(0, delta, 7);
      var s = { hip: st.hip, torso: st.torso, shrug: 7, head: 0, spine: 0.05, arm: { to: hand, hand: 180 },
                leg: { to: st.ankle, toe: st.leg } };
      return s;
    }
    var e0 = entry(5, -30, 0, null, [200, 87, 200], 0);
    var e1 = entry(3, -55, 2, [210, 82, 215], [150, 87, 150], 0);
    var e2 = entry(1.5, -76, 4, [125, 87, 125], [100, 87, 100], 0);
    C.register('freestanding-handstand', {
      duration: 8, hold: true, focus: ['shoulders', 'wrists', 'core', 'back'],
      guides: [{ type: 'vline', x: 0, y0: 0, y1: 232, label: 'one line over your hands' }],
      frames: [
        { at: 0, label: 'Kick up gently', pose: e0 },
        { at: 0.07, pose: e1 },
        { at: 0.13, pose: e2 },
        { at: 0.2, label: 'Push tall, glutes tight', key: true, pose: sway(0) },
        { at: 0.32, label: 'Fingertips press the floor', pose: sway(-1.4) },
        { at: 0.46, pose: sway(1.4) },
        { at: 0.58, pose: sway(-1) },
        { at: 0.7, pose: sway(1.2) },
        { at: 0.8, label: 'Come down with control', same: 3 },
        { at: 0.86, same: 2 },
        { at: 0.92, same: 1 }
      ]
    });
  })();

  // ---- push-up family ---------------------------------------------------------------------------------------
  // a push-up rep: top (plank result), bottom shoulder 17 above the floor, hands planted
  function pushUpFrames(o) {
    var hand = [0, 0], toe = o.toe;
    var top = plankOn(hand, toe, o.supY, { reach: o.topReach, lean: o.topLean });
    var tip = top.tip;
    function bottomAt(sy) {
      return line(tip, toe, solve(function (d) { return line(tip, toe, d, { reach: o.botReach }).shoulder[1] - sy; }, -30, 30),
                  { reach: o.botReach });
    }
    var bot = bottomAt(o.botY);
    var legs = { to: top.ankle, toe: toe };
    function pose(b, reach, spine, len, head) {
      return { hip: b.hip, torso: b.torso, spine: spine, reach: reach, head: head,
               arm: { to: hand, hand: o.hand, len: len }, leg: legs };
    }
    return { top: top, bot: bot, tip: tip,
             p0: pose(top, o.topReach, o.topSpine, 1, o.topHead), p1: pose(bot, o.botReach, o.botSpine, o.botLen, o.botHead) };
  }

  // ---- diamond-push-up ----
  (function () {
    var r = pushUpFrames({ toe: -76, supY: 0, topReach: 2, topLean: 10, botReach: 0, botY: 17,
                           topSpine: 0.1, botSpine: 0.1, botLen: 1, hand: 0, topHead: 0, botHead: -4 });
    C.register('diamond-push-up', {
      duration: 4, focus: ['arms', 'chest', 'core'],
      still: 0.3,
      frames: [
        { at: 0, label: 'Elbows brush your ribs', pose: r.p0 },
        { at: 0.5, label: 'Press up, arms locked', key: true, pose: r.p1 },
        { at: 0.56, same: 1 },
        { at: 0.86, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- feet-elevated-push-up ----
  (function () {
    var r = pushUpFrames({ toe: -76, supY: SEAT, topReach: 2, topLean: 4, botReach: -3, botY: 17,
                           topSpine: 0.05, botSpine: 0.05, botLen: 0.86, hand: 0, topHead: 0, botHead: -6 });
    var chair = { type: 'chair', x: r.tip[0] - 30, w: 42, h: SEAT, back: 'left' };
    C.register('feet-elevated-push-up', {
      duration: 4, focus: ['chest', 'shoulders', 'arms', 'core'],
      props: [chair],
      still: 0.3,
      frames: [
        { at: 0, label: 'Chest to just above floor', pose: r.p0 },
        { at: 0.5, label: 'Press up, one straight line', key: true, pose: r.p1 },
        { at: 0.56, same: 1 },
        { at: 0.86, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- pseudo-planche-push-up ----
  (function () {
    var r = pushUpFrames({ toe: -76, supY: 0, topReach: 5, topLean: 16, botReach: 3, botY: 16,
                           topSpine: 0.3, botSpine: 0.2, botLen: 1, hand: 180, topHead: 4, botHead: 2 });
    C.register('pseudo-planche-push-up', {
      duration: 4, focus: ['shoulders', 'chest', 'arms', 'core'],
      still: 0.3,
      guides: [{ type: 'vline', x: 0, y0: 0, y1: 90, label: 'shoulders past hands' }],
      frames: [
        { at: 0, label: 'Keep the lean, lower', pose: r.p0 },
        { at: 0.5, label: 'Press away, back rounds', key: true, pose: r.p1 },
        { at: 0.56, same: 1 },
        { at: 0.86, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- dip ----------------------------------------------------------------------------------------------------
  (function () {
    var hand = [0, 87];                                    // top of the backrest (two chairs back to back)
    // knees bent about 80 degrees, the same leg shape top and bottom: thighs a little behind the body, shins
    // trailing back and up, so the knees stay over 25 and the feet higher still at the bottom
    function pose(S, torso, shrug, head, thigh, shin, toe) {
      var hip = hipAt(S, torso, shrug);
      var ankle = G.chain(hip, [[thigh, B.thigh], [shin, B.shin]])[1];
      return { hip: hip, torso: torso, shrug: shrug, head: head, arm: { to: hand, hand: 0 },
               leg: { to: ankle, toe: toe } };
    }
    var top = pose([2, hand[1] + Math.sqrt(ARM * ARM - 4)], 78, -4, -4, -114, -194, -144);
    var bot = pose([12, 106], 62, 0, -4, -130, -210, -160);
    var chair = { type: 'chair', x: -4, w: 42, h: SEAT, back: 'left' };
    C.register('dip', {
      duration: 4, focus: ['chest', 'arms', 'shoulders'],
      props: [chair],
      still: 0.3,
      frames: [
        { at: 0, label: 'Lean forward, lower slowly', pose: top },
        { at: 0.5, label: 'Press up, shoulders down', key: true, pose: bot },
        { at: 0.56, same: 1 },
        { at: 0.86, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();
})();
