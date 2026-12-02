/*
 * js/poses/legs-core.js  ->  registers 8 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 *   single-leg-glute-bridge  assisted-pistol-squat  box-pistol-squat  pistol-squat
 *   hollow-body-rock  arch-body-hold  hanging-knee-raise  lying-leg-raise
 *
 * Legs and core batch. Conventions follow js/poses/reference.js (read its header): the figure faces +x, floor
 * work has the head toward -x when lying on the back (torso near 180) and toward +x face-down (torso near 0),
 * the near leg is the working / planted one, contacts are placed with helpers instead of typed numbers.
 * Requires js/figure-core.js to be loaded first. Pure data + maths: no DOM, works from file:// and in Node.
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;                  // 62: shoulder to grip, arm locked
  var LEG = B.thigh + B.shin;                        // 87: hip to ankle, leg locked
  var MAT = 2.5;                                     // thickness of the mat (C.DIMS.matH)
  var LIE = 13;                                      // torso line height when lying (head centre rests on the mat)
  var BAR = [0, 232];                                // pull-up bar height used by the reference file

  // root of f between lo and hi (f(lo) and f(hi) must differ in sign)
  function solve(f, lo, hi) {
    var flo = f(lo);
    for (var i = 0; i < 60; i++) {
      var m = (lo + hi) / 2, fm = f(m);
      if ((fm < 0) === (flo < 0)) { lo = m; flo = fm; } else { hi = m; }
    }
    return (lo + hi) / 2;
  }
  // hanging or supported with the arm straight: hip for a shoulder at S
  function hipAt(S, torso, shrug, reach) { return G.hipFromShoulder(S, torso, shrug || 0, reach || 0); }
  // a straight leg (FK) at world angle d; pointed toes unless toe is given
  function straight(d, toe) { return { a: d, b: d, toe: toe === undefined ? d : toe }; }

  // ---- 1. single-leg-glute-bridge ------------------------------------------------------------------------
  (function () {
    // Lying on the back (head toward -x). The upper back (chest point) and the head stay on the mat; the hips
    // lift on an arc about the shoulders. Planted foot: flat, heel down. Free leg: straight, parallel to the
    // working thigh (knee to knee), so at the top knee, hip and shoulder are one line.
    var CH = [-52, LIE];                                  // chest point on the mat, fixed
    var foot = G.ankleFlat(46); foot[1] += MAT;           // planted flat foot on the mat
    var plant = { to: foot, toe: 0 };
    var hand = [CH[0] + 61, MAT];                         // palms down beside the body, arm locked
    var arms = { to: hand, hand: 0 };
    function hipFor(th) { return G.polar(CH, th, B.torso); }      // th = how far the hips are lifted (deg)
    function thighDeg(th) { var h = hipFor(th); return G.angle(h, G.ik(h, foot, B.thigh, B.shin, 1).mid); }
    var top = solve(function (th) { return thighDeg(th) - th; }, 5, 40);   // knee, hip, shoulder in line
    function pose(th, spine, freeDeg) {
      return { hip: hipFor(th), torso: 180 + th, spine: spine, head: th, arm: arms,
               legNear: plant, legFar: straight(freeDeg, freeDeg + 90) };
    }
    var bot = pose(0, 0, thighDeg(0) + 3);
    var up = pose(top, 0, top + 2);
    var half = pose(top / 2, 0, (thighDeg(0) + 3 + top + 2) / 2);   // on the arc, so the shoulders stay put
    C.register('single-leg-glute-bridge', {
      duration: 4.2, focus: ['hips', 'legs'],
      props: [{ type: 'mat', x: -125, w: 240 }],
      guides: [{ type: 'label', at: [-34, 78], text: 'knee, hip, shoulder in line' }],
      frames: [
        { at: 0, label: 'Drive through your heel', pose: bot },
        { at: 0.17, ease: 'in', pose: half },
        { at: 0.36, ease: 'out', label: 'Squeeze glute for 1 second', key: true, pose: up },
        { at: 0.5, label: 'Lower slowly', same: 2 },
        { at: 0.72, ease: 'in', same: 1 },
        { at: 0.93, ease: 'out', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- single-leg squat family ---------------------------------------------------------------------------
  // The standing foot is planted flat at x 0 in every frame; only the hip, trunk, arms and free leg move.
  var STAND = G.ankleFlat(0);
  var plantFoot = { to: STAND, toe: 0 };
  var topHip = [0, STAND[1] + LEG];                      // standing leg exactly straight

  // ---- 2. assisted-pistol-squat --------------------------------------------------------------------------
  (function () {
    var GRIP = [50, 104];                               // hand on the door-frame edge, about waist-to-chest height
    var arms = { to: GRIP };
    function pose(hip, torso, head, freeDeg) {
      return { hip: hip, torso: torso, head: head, arm: arms, legNear: plantFoot, legFar: { a: freeDeg, b: freeDeg } };
    }
    C.register('assisted-pistol-squat', {
      duration: 4.6, focus: ['legs', 'hips'],
      props: [{ type: 'doorframe', x: GRIP[0] }],
      frames: [
        { at: 0, label: 'Sit back and down slowly', pose: pose(topHip, 82, 4, -22) },
        { at: 0.5, label: 'Stand up with your leg', key: true, pose: pose([-13, 23], 62, -14, -6) },
        { at: 0.57, same: 1 },
        { at: 0.9, label: 'Stand tall, fingertips only', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 3. box-pistol-squat -------------------------------------------------------------------------------
  (function () {
    var SEAT = 45;
    var chair = { type: 'chair', x: -56, w: 44, h: SEAT, back: 'left' };   // front edge at x -12, behind the heel
    function pose(hip, torso, head, armDeg, freeDeg) {
      return { hip: hip, torso: torso, head: head, arm: { a: armDeg, b: armDeg + 2 },
               legNear: plantFoot, legFar: { a: freeDeg, b: freeDeg } };
    }
    C.register('box-pistol-squat', {
      duration: 4.6, focus: ['legs', 'hips'],
      props: [chair],
      frames: [
        { at: 0, label: 'Sit back slowly', pose: pose(topHip, 90, 0, 4, -24) },
        { at: 0.5, label: 'Touch lightly, then drive up', key: true, pose: pose([-22, SEAT + 11], 54, -24, 8, -12) },
        { at: 0.6, same: 1 },
        { at: 0.9, label: 'Reach forward, stand tall', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 4. pistol-squat -----------------------------------------------------------------------------------
  (function () {
    function pose(hip, torso, head, armDeg, freeDeg) {
      return { hip: hip, torso: torso, head: head, arm: { a: armDeg, b: armDeg },
               legNear: plantFoot, legFar: { a: freeDeg, b: freeDeg } };
    }
    C.register('pistol-squat', {
      duration: 4.6, focus: ['legs', 'hips'],
      frames: [
        { at: 0, label: 'Sit back, arms forward', pose: pose(topHip, 90, 0, 4, -20) },
        { at: 0.5, label: 'Drive up through the foot', key: true, pose: pose([-13, 22], 46, -24, 16, -5) },
        { at: 0.58, same: 1 },
        { at: 0.9, label: 'Stand tall, leg stays up', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 5. hollow-body-rock -------------------------------------------------------------------------------
  (function () {
    // The hollow shape of hollow-body-hold, turned as one rigid piece about the lower back.
    var HIP = [0, LIE], PIVOT = [-6, MAT];
    var T = 164, SPINE = 0.6, HEAD = 18, ARMS = 172, LEGS = 24;
    function pose(phi) {
      return { hip: G.rotate(HIP, phi, PIVOT), torso: T + phi, spine: SPINE, head: HEAD,
               arm: { a: ARMS + phi, b: ARMS + phi }, leg: { a: LEGS + phi, b: LEGS + phi, toe: LEGS + phi } };
    }
    var AMP = 7;
    C.register('hollow-body-rock', {
      duration: 4, focus: ['core'],
      props: [{ type: 'mat', x: -125, w: 240 }],
      frames: [
        { at: 0, label: 'Rock as one stiff piece', key: true, pose: pose(0) },
        { at: 0.125, ease: 'out', pose: pose(AMP) },
        { at: 0.25, ease: 'in', pose: pose(0) },
        { at: 0.375, ease: 'out', pose: pose(-AMP) },
        { at: 0.5, ease: 'in', label: 'Low back stays rounded', pose: pose(0) },
        { at: 0.625, ease: 'out', pose: pose(AMP) },
        { at: 0.75, ease: 'in', pose: pose(0) },
        { at: 0.875, ease: 'out', pose: pose(-AMP) },
        { at: 1, ease: 'in', same: 0 }
      ]
    });
  })();

  // ---- 6. arch-body-hold ---------------------------------------------------------------------------------
  (function () {
    // Face down, head toward +x. The pelvis stays on the mat; chest, arms and straight legs lift together.
    var HIP = [0, LIE];
    function pose(lift, legLift, spine, shrug, armsDeg) {
      var legDeg = 181.5 - legLift;
      return { hip: HIP, torso: lift, spine: spine, shrug: shrug, head: 0,
               armNear: { a: armsDeg, b: armsDeg }, armFar: { a: armsDeg - 2, b: armsDeg - 2 },
               legNear: straight(legDeg), legFar: straight(legDeg + 1.5) };
    }
    var flat = pose(0, 0, 0, 0, 0);
    var arch = pose(16, 17, -0.6, 5, 14);
    C.register('arch-body-hold', {
      duration: 7, hold: true, focus: ['back', 'hips'],
      props: [{ type: 'mat', x: -125, w: 260 }],
      frames: [
        { at: 0, label: 'Lift chest, arms and legs', pose: flat },
        { at: 0.22, label: 'Squeeze glutes, eyes ahead', key: true, pose: arch },
        { at: 0.8, label: 'Lower with control', same: 1 }
      ]
    });
  })();

  // ---- 7. hanging-knee-raise -----------------------------------------------------------------------------
  (function () {
    var S = G.polar(BAR, -90, ARM);                       // straight arms: the shoulder joint never moves
    var arms = { to: BAR };
    function pose(torso, shrug, spine, head, thigh, shin) {
      return { hip: hipAt(S, torso, shrug), torso: torso, spine: spine, shrug: shrug, head: head, arm: arms,
               legNear: { a: thigh, b: shin, toe: shin },
               legFar: { a: thigh + 3, b: shin + 3, toe: shin + 3 } };
    }
    var hang = pose(88, 2, 0.15, 0, -82, -82);
    var curl = pose(99, -3, 0.7, 10, 58, -100);
    C.register('hanging-knee-raise', {
      duration: 4.6, focus: ['core', 'hips'],
      props: [{ type: 'bar', at: BAR }],
      view: { x: -36, y: 2, w: 110, h: 244.5 },
      frames: [
        { at: 0, label: 'Knees up, curl your hips', pose: hang },
        { at: 0.36, label: 'Lower slowly, no swing', key: true, pose: curl },
        { at: 0.46, same: 1 },
        { at: 0.92, label: 'Hang still, shoulders down', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();

  // ---- 8. lying-leg-raise --------------------------------------------------------------------------------
  (function () {
    // On the back, head toward -x. The chest point and head stay down; at the top the pelvis curls off the mat.
    var CH = [-52, LIE];
    var hand = [CH[0] + 60, MAT];                         // palms flat beside the hips
    function pose(curl, legDeg) {
      var hip = G.polar(CH, curl, B.torso);
      return { hip: hip, torso: 180 + curl, spine: curl ? 0.3 : 0, head: curl, arm: { to: hand, hand: 0 },
               leg: straight(legDeg) };
    }
    var low = pose(0, 3);
    var mid = pose(0, 80);
    var top = pose(6, 94);
    C.register('lying-leg-raise', {
      duration: 4.2, focus: ['core', 'hips'],
      props: [{ type: 'mat', x: -125, w: 240 }],
      frames: [
        { at: 0, label: 'Legs up to the ceiling', pose: low },
        { at: 0.26, ease: 'in', pose: mid },
        { at: 0.34, ease: 'out', label: 'Curl hips up at the top', key: true, pose: top },
        { at: 0.4, label: 'Lower slowly, back flat', same: 2 },
        { at: 0.48, ease: 'in', same: 1 },
        { at: 0.93, ease: 'out', label: 'Stop just above the floor', same: 0 },
        { at: 1, same: 0 }
      ]
    });
  })();
})();
