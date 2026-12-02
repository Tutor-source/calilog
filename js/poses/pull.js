/*
 * js/poses/pull.js  ->  registers 8 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 *   dead-hang  chin-up  negative-pull-up  chest-to-bar-pull-up  table-row  straight-bar-dip
 *   muscle-up-negative  muscle-up
 *
 * Pose format and API: the header of js/figure-core.js. Conventions: js/poses/reference.js.
 * Requires js/figure-core.js to be loaded first. Pure data + maths: no DOM, works from file:// and in Node.
 *
 * Hanging exercises: the pull-up bar is at [0, 232], the figure faces +x and hangs BEHIND the bar (x < 0),
 * both hands grip the bar centre (IK target = the bar), legs are straight FK limbs with pointed toes.
 * The muscle-ups share one set of key shoulder positions (MU below) so that the positive and the negative
 * pass through exactly the same positions; the dip uses a lower bar (130) so its floor shows.
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;                  // 62: shoulder to grip, arm locked
  var LEG = B.thigh + B.shin;                        // 87: hip to ankle, leg locked

  // ---- helpers -------------------------------------------------------------------------------------------
  // root of f between lo and hi (f(lo) and f(hi) must differ in sign)
  function solve(f, lo, hi) {
    var flo = f(lo);
    for (var i = 0; i < 60; i++) {
      var m = (lo + hi) / 2, fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return (lo + hi) / 2;
  }
  function hipAt(S, torso, shrug, reach) { return G.hipFromShoulder(S, torso, shrug || 0, reach || 0); }
  function legs(a) { return { a: a, b: a, toe: a }; }            // straight legs, toes pointed
  // an IK foot: ankle "len" away from the hip in direction deg, toes pointed along toe
  function footAt(hip, deg, len, toe) { return { to: G.polar(hip, deg, len), toe: toe }; }
  // the shoulder for a body that hangs on straight arms and swings by phi degrees about the bar
  function swingS(bar, phi) { return G.polar(bar, -90 + phi, ARM); }

  var BAR = [0, 232];
  // Body placed so that the bar meets the torso: "s" units up from the hip and "off" units in front of the
  // torso line (the chest is about 10 deep, so off 10 = the bar pressing on the front of the body).
  function byBar(bar, torso, s, off, shrug, reach, head, spine, legDeg, hand) {
    var T = G.dir(torso), F = G.dir(torso - 90);
    var arm = { to: bar };
    if (hand !== undefined) arm.hand = hand;
    return { hip: [bar[0] - s * T[0] - off * F[0], bar[1] - s * T[1] - off * F[1]], torso: torso, spine: spine,
             shrug: shrug, reach: reach, head: head, arm: arm, leg: legs(legDeg) };
  }

  // ---- 1. dead-hang --------------------------------------------------------------------------------------
  (function () {
    // passive hang: arms locked, the shoulders rise to the ears and the body swings a degree or two
    function hang(phi, shrug, torso, spine, legDeg) {
      var S = swingS(BAR, phi);
      return { hip: hipAt(S, torso + phi, shrug, 3), torso: torso + phi, spine: spine, shrug: shrug, reach: 3, head: 22,
               arm: { to: BAR }, leg: legs(legDeg + phi) };
    }
    C.register('dead-hang', {
      duration: 7, hold: true, focus: ['arms', 'shoulders', 'wrists'],
      view: { x: -23, y: -3, w: 57, h: 256 },
      props: [{ type: 'bar', at: BAR }],
      frames: [
        { at: 0, label: 'Grip hard, thumbs wrapped', pose: hang(0, 1, 90, 0.1, -82) },
        { at: 0.14, label: 'Hang long and still', key: true, pose: hang(0, 8, 88, 0.12, -78) },
        { at: 0.34, label: 'Breathe slowly', pose: hang(3, 8, 88, 0.16, -78) },
        { at: 0.54, pose: hang(-2.2, 8, 88, 0.1, -78) },
        { at: 0.74, pose: hang(1.6, 8, 88, 0.16, -78) },
        { at: 0.86, label: 'Step down before grip fails', pose: hang(0, 8, 88, 0.12, -78) }
      ]
    });
  })();

  // ---- 2. chin-up ----------------------------------------------------------------------------------------
  (function () {
    var hangS = G.polar(BAR, -90, ARM);
    var topS = [BAR[0] - 17, BAR[1] - 7];
    var midS = [BAR[0] - 22, BAR[1] - 37];
    C.register('chin-up', {
      duration: 4.2, focus: ['arms', 'back'],
      view: { x: -49, y: -1, w: 81, h: 269 },
      props: [{ type: 'bar', at: BAR }],
      guides: [{ type: 'label', at: [4, 262], text: 'palms face you' }],
      frames: [
        { at: 0, label: 'Elbows down to your ribs',
          pose: { hip: hipAt(hangS, 88, 6, 2), torso: 88, spine: 0.2, shrug: 6, reach: 2, head: 18, arm: { to: BAR }, leg: legs(-78) } },
        { at: 0.16, ease: 'linear', pose: { hip: hipAt(midS, 100, 1, -1), torso: 100, spine: 0, shrug: 1, reach: -1, head: -8,
                            arm: { to: BAR }, leg: legs(-80) } },
        { at: 0.34, ease: 'out', label: 'Lower to straight arms', key: true,
          pose: { hip: hipAt(topS, 98, -3, -3), torso: 98, spine: -0.2, shrug: -3, reach: -3, head: -16,
                  arm: { to: BAR }, leg: legs(-80) } },
        { at: 0.42, same: 2 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 3. negative-pull-up -------------------------------------------------------------------------------
  (function () {
    var BOX_H = 84;
    // body: shoulder = bar + d * dir(ang), measured from the bar
    function body(d, ang, torso, shrug, reach, head, spine) {
      var S = G.polar(BAR, ang, d);
      return { hip: hipAt(S, torso, shrug, reach), torso: torso, shrug: shrug, reach: reach, head: head, spine: spine };
    }
    function pose(b, nearFoot, farFoot) {
      return { hip: b.hip, torso: b.torso, spine: b.spine, shrug: b.shrug, reach: b.reach, head: b.head,
               arm: { to: BAR }, legNear: nearFoot, legFar: farFoot };
    }
    var top = body(17.9, -153.4, 98, -3, -3, -12, 0);
    var mid1 = body(43, -120.7, 98, 1, -1, -6, 0.1);
    var mid2 = body(52, -103.5, 93, 5, 0, -3, 0.2);
    var hang = body(62, -90, 88, 7, 2, 18, 0.2);
    var stand = pose(top, { to: [-24, BOX_H + B.ankleH], toe: 0 }, { to: [-20, BOX_H + B.ankleH], toe: 0 });
    var lifted = pose(top, footAt(top.hip, -80, 85, -80), footAt(top.hip, -77, 84, -77));
    var l1 = pose(mid1, footAt(mid1.hip, -76, 85, -76), footAt(mid1.hip, -73, 85, -73));
    var l2 = pose(mid2, footAt(mid2.hip, -75, 84, -75), footAt(mid2.hip, -73, 83, -73));
    var hung = pose(hang, footAt(hang.hip, -76, 86, -76), footAt(hang.hip, -80, 86, -80));
    C.register('negative-pull-up', {
      duration: 7, focus: ['back', 'arms'],
      view: { x: -76, y: -12, w: 107, h: 279 },
      props: [{ type: 'bar', at: BAR }, { type: 'box', x: -64, w: 56, h: BOX_H }],
      frames: [
        { at: 0, label: 'Chin over the bar, chest up', key: true, pose: stand },
        { at: 0.07, label: 'Lower as slowly as you can', pose: lifted },
        { at: 0.3, ease: 'linear', pose: l1 },
        { at: 0.56, ease: 'linear', pose: l2 },
        { at: 0.8, ease: 'out', label: 'Step back up', pose: hung },
        { at: 0.88, same: 2 },
        { at: 0.94, same: 1 }
      ]
    });
  })();

  // ---- 4. chest-to-bar-pull-up ---------------------------------------------------------------------------
  (function () {
    var hangS = G.polar(BAR, -90, ARM);
    var hang = { hip: hipAt(hangS, 90, 5, 2), torso: 90, spine: 0.25, shrug: 5, reach: 2, head: 18, arm: { to: BAR }, leg: legs(-76) };
    var mid = (function () {
      var S = [BAR[0] - 22, BAR[1] - 37];
      return { hip: hipAt(S, 102, 0, -1), torso: 102, spine: 0, shrug: 0, reach: -1, head: -8,
               arm: { to: BAR }, leg: legs(-70) };
    })();
    var top = byBar(BAR, 108, 40, 10.5, -3, -3, -20, -0.25, -66);
    C.register('chest-to-bar-pull-up', {
      duration: 4, focus: ['back', 'arms', 'chest'],
      view: { x: -50, y: 0, w: 100, h: 277 },
      props: [{ type: 'bar', at: BAR }],
      frames: [
        { at: 0, label: 'Pull fast, chest to the bar', pose: hang },
        { at: 0.16, ease: 'in', pose: mid },
        { at: 0.3, ease: 'out', label: 'Elbows down and behind you', key: true, pose: top },
        { at: 0.37, label: 'Lower under control', same: 2 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 5. table-row --------------------------------------------------------------------------------------
  (function () {
    var TABLE_H = 75, GRIP = [0, TABLE_H], TOE = 80;
    // The body is a straight line pivoting on the planted heels (the ankle never moves, the foot keeps its
    // angle): bottom = straight arms, the body almost on the floor; top = chest pulled to the table edge.
    var sx = -18;
    var S0 = [sx, TABLE_H - Math.sqrt(ARM * ARM - sx * sx)];
    var a0 = solve(function (a) { return G.foot(G.add(S0, G.polar([0, 0], -a, LEG + B.torso)), TOE).heel[1]; }, -5, 20);
    var ankle = G.add(S0, G.polar([0, 0], -a0, LEG + B.torso));
    function lying(a) {                    // body angle a above the horizontal, chest toward -x
      var hip = G.add(ankle, G.polar([0, 0], 180 - a, LEG));
      return { hip: hip, torso: 180 - a };
    }
    var a1 = solve(function (a) { return G.shoulderFromHip(lying(a).hip, 180 - a, 0, 0)[1] - 62; }, 0, 50);
    var low = lying(a0), high = lying(a1);
    var feet = { to: ankle, toe: TOE };
    function pose(b, head, spine) {
      return { hip: b.hip, torso: b.torso, head: head, spine: spine, arm: { to: GRIP, hand: 90 }, leg: feet };
    }
    C.register('table-row', {
      duration: 4, focus: ['back', 'arms'],
      view: { x: -59, y: -12, w: 221, h: 108 },
      props: [{ type: 'table', x: 0, w: 150, h: TABLE_H }],
      frames: [
        { at: 0, label: 'Pull chest to the table edge', pose: pose(low, 0, 0) },
        { at: 0.4, label: 'Lower to straight arms', key: true, pose: pose(high, 0, 0) },
        { at: 0.48, same: 1 },
        { at: 0.9, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 6. straight-bar-dip -------------------------------------------------------------------------------
  var DIP_BAR = [0, 130];
  (function () {
    var topS = [3, DIP_BAR[1] + Math.sqrt(ARM * ARM - 9)];
    var arm = { to: DIP_BAR, hand: 0 };
    var up = { hip: hipAt(topS, 74, -4), torso: 74, shrug: -4, head: -4, arm: arm, leg: legs(-80) };
    var down = byBar(DIP_BAR, 52, 32, 10, -3, 0, -12, 0, -58, 0);
    C.register('straight-bar-dip', {
      duration: 4, focus: ['chest', 'arms', 'shoulders'],
      view: { x: -40, y: 8, w: 75, h: 229 },
      props: [{ type: 'bar', at: DIP_BAR }],
      frames: [
        { at: 0, label: 'Lean forward, lower slowly', pose: up },
        { at: 0.5, label: 'Press up to locked arms', key: true, pose: down },
        { at: 0.56, same: 1 },
        { at: 0.88, same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 7 + 8. muscle-up and muscle-up-negative ------------------------------------------------------------
  (function () {
    // pose from the shoulder position relative to the bar (hands never leave it)
    function at(dx, dy, torso, shrug, reach, head, spine, legDeg, hand) {
      var S = [BAR[0] + dx, BAR[1] + dy];
      var arm = { to: BAR };
      if (hand !== undefined) arm.hand = hand;
      return { hip: hipAt(S, torso, shrug, reach), torso: torso, spine: spine, shrug: shrug, reach: reach, head: head,
               arm: arm, leg: legs(legDeg) };
    }
    var hang = at(0, -ARM, 92, 5, 2, 18, 0.25, -72);
    var pull1 = at(-22, -38, 106, 0, -1, -8, 0.1, -66);
    var pull = byBar(BAR, 115, 34, 10.5, -3, -2, -18, -0.2, -58);
    var trans = byBar(BAR, 85, 26, 10.5, -3, 0, -25, 0, -75, 40);
    var dip = byBar(BAR, 55, 34, 10, -3, 2, -12, 0, -65, 0);
    var MU_VIEW = { x: -52, y: 2, w: 117, h: 336 };
    var lock = at(2, Math.sqrt(ARM * ARM - 4), 74, -4, 0, 0, 0, -84, 0);

    C.register('muscle-up', {
      duration: 6, focus: ['back', 'chest', 'arms'],
      view: MU_VIEW,
      props: [{ type: 'bar', at: BAR }],
      frames: [
        { at: 0, label: 'Pull fast to lower chest', pose: hang },
        { at: 0.06, ease: 'in', pose: pull1 },
        { at: 0.11, ease: 'linear', label: 'Elbows over the bar, fast', pose: pull },
        { at: 0.16, ease: 'linear', pose: trans },
        { at: 0.25, ease: 'out', label: 'Chest over, press to lockout', key: true, pose: dip },
        { at: 0.36, pose: lock },
        { at: 0.5, label: 'Lower under control', same: 5 },
        { at: 0.64, ease: 'linear', same: 4 },
        { at: 0.74, ease: 'linear', same: 3 },
        { at: 0.83, ease: 'linear', same: 2 },
        { at: 0.91, ease: 'linear', same: 1 },
        { at: 1, ease: 'out', same: 0 }
      ]
    });

    C.register('muscle-up-negative', {
      duration: 8, focus: ['back', 'chest', 'arms'],
      view: MU_VIEW,
      props: [{ type: 'bar', at: BAR }],
      frames: [
        { at: 0, label: 'Lean over, lower into a dip', pose: lock },
        { at: 0.1, label: 'Keep the bar close to you', pose: dip },
        { at: 0.3, ease: 'linear', label: 'Slowest where chest passes', key: true, pose: trans },
        { at: 0.5, ease: 'linear', label: 'Elbows drop below the bar', pose: pull },
        { at: 0.68, ease: 'linear', label: 'Lower to a full hang', pose: pull1 },
        { at: 0.82, ease: 'out', pose: hang },
        { at: 0.84, label: 'Jump back to the top', same: 4 },
        { at: 0.89, ease: 'linear', same: 3 },
        { at: 0.93, ease: 'linear', same: 2 },
        { at: 0.97, ease: 'linear', same: 1 }
      ]
    });
  })();
})();
