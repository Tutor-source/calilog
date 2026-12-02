/*
 * js/poses/levers.js  ->  registers 10 exercises with window.CaliFigureCore (attaches no global of its own)
 *
 * The front and back lever progressions, all hanging from the bar at [0, 232] (the reference bar).
 *
 *   front lever family (face up, head toward -x, legs toward +x):
 *     tuck-front-lever  advanced-tuck-front-lever  one-leg-front-lever  straddle-front-lever  front-lever
 *   back lever family (face down, head toward +x, legs toward -x):
 *     skin-the-cat  tuck-back-lever  advanced-tuck-back-lever  straddle-back-lever  back-lever
 *
 * HOW THE POSES ARE MADE
 *   Every pose is a "shape": the body turned by torso angle t about a shoulder that sits exactly 62 from the
 *   bar (arms locked, both IK to the bar centre). build(shape) puts the hip where that shoulder needs it, so
 *   the arms are straight in every frame. A move is a list of stops; expand() fills in a sub-frame about every
 *   18 degrees of torso turn between two stops, so the straight-arm IK never has to stretch between frames
 *   (the shoulder is placed on its circle round the bar in every sub-frame). Legs are FK, with the thigh at
 *   (torso - hip angle) and the shin at (thigh - knee bend), so every leg angle stays continuous.
 *   Torso angles never wrap: the front lever family turns 90 (hang) -> 180 (level, face up); the back lever
 *   family turns -60 (hips high) -> 0 (level, face down); skin the cat turns 90 -> 420 and back.
 *   The straddles use len < 1 and a small near/far angle offset to suggest legs spread out of the plane.
 *   Each exercise gets an explicit view that frames the bar and the whole body through the loop (no floor).
 *   Leaving the floor out is deliberate: no lever position touches or nears it, and adding it would make every
 *   view about three quarters taller and the figure correspondingly smaller in the thumbnails.
 */
(function () {
  'use strict';
  var C = window.CaliFigureCore;
  var G = C.G;
  var B = C.BODY;

  var ARM = B.upperArm + B.foreArm;            // 62: shoulder to bar, arms locked
  var BAR = [0, 232];
  var STEP = 18;                               // largest torso turn between two frames, degrees

  // ---- legs (FK, toes pointed along the shin) -----------------------------------------------------------------
  function leg(a, b, len) { return { a: a, b: b, toe: b, len: len === undefined ? 1 : len }; }
  function straight(a, len) { return leg(a, a, len); }
  // thigh at (torso - hip angle), shin at (thigh - knee bend); hip angle 180 and bend 0 = straight
  function tuck(t, hipAngle, kneeBend, len) { return leg(t - hipAngle, t - hipAngle - kneeBend, len); }

  // ---- shapes ---------------------------------------------------------------------------------------------------
  // t torso angle, phi the shoulder's angle round the bar (-90 = straight below it), near / far legs
  function shape(o) {
    return { t: o.t, phi: o.phi, shrug: o.shrug || 0, reach: o.reach || 0, spine: o.spine || 0, head: o.head || 0,
             near: o.near, far: o.far || o.near };
  }
  function mix(a, b, k) { return a + (b - a) * k; }
  function mixLeg(a, b, k) {
    return { a: mix(a.a, b.a, k), b: mix(a.b, b.b, k), toe: mix(a.toe, b.toe, k), len: mix(a.len, b.len, k) };
  }
  function mixShape(A, Z, k) {
    return {
      t: mix(A.t, Z.t, k), phi: mix(A.phi, Z.phi, k), shrug: mix(A.shrug, Z.shrug, k),
      reach: mix(A.reach, Z.reach, k), spine: mix(A.spine, Z.spine, k), head: mix(A.head, Z.head, k),
      near: mixLeg(A.near, Z.near, k), far: mixLeg(A.far, Z.far, k)
    };
  }
  function build(s) {
    var S = G.polar(BAR, s.phi, ARM);
    return {
      hip: G.hipFromShoulder(S, s.t, s.shrug, s.reach), torso: s.t, spine: s.spine, head: s.head,
      shrug: s.shrug, reach: s.reach, arm: { to: BAR }, legNear: s.near, legFar: s.far
    };
  }
  function round4(v) { return Math.round(v * 10000) / 10000; }

  // ---- stops -> frames ----------------------------------------------------------------------------------------
  // stop: { sh: shape, at, label?, key?, rest?: false (passed through without stopping), same?: earlier stop index }
  // A stop with "same" repeats that stop's frame (a hold); the last stop at 1 repeats frame 0.
  function expand(stops) {
    var frames = [], at = [];                      // at[i] = index of stop i's frame
    function shapeOf(st) { return st.same !== undefined ? stops[st.same].sh : st.sh; }
    stops.forEach(function (st, i) {
      var shp = shapeOf(st), prev = i > 0 ? stops[i - 1] : null, ease = null;
      if (prev && shapeOf(prev) !== shp) {
        var prevShape = shapeOf(prev);
        var prevRest = prev.rest !== false, rest = st.rest !== false;
        var n = Math.max(1, Math.ceil(Math.abs(shp.t - prevShape.t) / STEP));
        for (var k = 1; k < n; k++) {
          frames.push({ at: round4(mix(prev.at, st.at, k / n)), ease: k === 1 && prevRest ? 'in' : 'linear',
                        pose: build(mixShape(prevShape, shp, k / n)) });
        }
        ease = n > 1 ? (rest ? 'out' : 'linear')
                     : (prevRest && rest ? 'inOut' : (prevRest ? 'in' : (rest ? 'out' : 'linear')));
      }
      var f = { at: round4(st.at) };
      if (st.same !== undefined) f.same = st.at === 1 ? 0 : at[st.same]; else f.pose = build(st.sh);
      if (ease) f.ease = ease;
      if (st.label !== undefined) f.label = st.label;
      if (st.key) f.key = true;
      frames.push(f);
      at[i] = frames.length - 1;
    });
    return frames;
  }

  // ---- view: bar and the whole body through the loop, 12 units of padding, no floor -------------------------------
  function fitView(spec) {
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    function p(q) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    for (var i = 0; i <= 240; i++) {
      var J = C.sample(spec, i / 240).joints, r = B.headR;
      [J.hip, J.chest, J.shoulder, J.neck, G.quad(J.hip, J.spineCtrl, J.chest, 0.5),
       [J.head[0] - r, J.head[1] - r], [J.head[0] + r, J.head[1] + r]].forEach(p);
      ['armNear', 'armFar', 'legNear', 'legFar'].forEach(function (n) {
        var L = J[n];
        [L.root, L.mid, L.end].forEach(p);
        if (L.tip) p(L.tip); else { p(L.toe); p(L.heel); }
      });
    }
    p([BAR[0] - 2.5, BAR[1] + 2.5]);
    (spec.guides || []).forEach(function (g) { if (g.type === 'hline') { p([g.x0, g.y]); p([g.x1, g.y]); } else p(g.at); });
    var pad = 12;
    return { x: Math.round((x0 - pad) * 10) / 10, y: Math.round((y0 - pad) * 10) / 10,
             w: Math.round((x1 - x0 + 2 * pad) * 10) / 10, h: Math.round((y1 - y0 + 2 * pad) * 10) / 10 };
  }
  function register(id, spec) {
    var out = {};
    Object.keys(spec).forEach(function (k) { out[k] = spec[k]; });
    out.props = [{ type: 'bar', at: BAR }];
    out.view = fitView(spec);                      // spec itself stays untouched (the core caches per object)
    C.register(id, out);
  }
  // a dashed line at the lever height plus a short caption underneath it, in the clear space below the body
  function level(y, x0, x1, label, labelX) {
    return [{ type: 'hline', y: Math.round(y * 10) / 10, x0: x0, x1: x1 },
            { type: 'label', at: [labelX, Math.round((y - 20) * 10) / 10], text: label }];
  }

  // =====================================================================================================================
  // FRONT LEVER FAMILY. Face up, t = 180 at the lever (head toward -x). The shoulder sits 8.6 on the head side of
  // the bar (phi -98) and is pressed down (shrug -3): arms straight, pushing the bar toward the hips.
  // =====================================================================================================================
  var FL_PHI = -98;
  var FL_Y = BAR[1] + ARM * Math.sin(FL_PHI * Math.PI / 180);     // shoulder and hip height at the lever, 170.6

  var hang = shape({ t: 90, phi: -90, shrug: 7, spine: 0.1, near: straight(-80) });
  var hangTuck = shape({ t: 90, phi: -90, shrug: 2, spine: 0.3, head: 8,
                         near: tuck(90, 60, 130), far: tuck(90, 56, 125) });
  var tuckLever = shape({ t: 180, phi: FL_PHI, shrug: -3, spine: 0.35, head: 4,
                          near: tuck(180, 50, 145), far: tuck(180, 46, 140) });
  var advLever = shape({ t: 180, phi: FL_PHI, shrug: -3, spine: 0.05, head: 2,
                         near: leg(92, -6), far: leg(100, 0) });
  var oneLegLever = shape({ t: 180, phi: FL_PHI, shrug: -3, head: 2, near: straight(0), far: leg(100, 0) });
  var flLever = shape({ t: 180, phi: FL_PHI, shrug: -3, head: 2, near: straight(0) });
  var flRaised = shape({ t: 240, phi: FL_PHI, shrug: -3, head: 2, near: straight(60) });   // legs up at 60 degrees
  var strLever = shape({ t: 180, phi: FL_PHI, shrug: -3, head: 2, near: straight(-6, 0.8), far: straight(6, 0.7) });
  var strRaised = shape({ t: 240, phi: FL_PHI, shrug: -3, head: 2, near: straight(54, 0.8), far: straight(66, 0.7) });

  register('tuck-front-lever', {
    duration: 8, hold: true, focus: ['back', 'core', 'shoulders'],
    guides: level(FL_Y, -88, 112, 'back level', 60),
    frames: expand([
      { sh: hang, at: 0, label: 'Hang, shoulders down' },
      { sh: hangTuck, at: 0.08, label: 'Tuck, lean back, lift hips' },
      { sh: tuckLever, at: 0.25, key: true, label: 'Back level, arms straight' },
      { same: 2, at: 0.7, label: 'Lower to a hang, slowly' },
      { sh: hangTuck, at: 0.92 },
      { same: 0, at: 1 }
    ])
  });

  register('advanced-tuck-front-lever', {
    duration: 7, hold: true, focus: ['back', 'core', 'shoulders'],
    guides: level(FL_Y, -88, 112, 'back flat', 60),
    frames: expand([
      { sh: tuckLever, at: 0, label: 'Start in a tuck, back level' },
      { same: 0, at: 0.08, label: 'Knees out, flatten your back' },
      { sh: advLever, at: 0.26, key: true, label: 'Knees over hips, back flat' },
      { same: 2, at: 0.74, label: 'Knees back to your chest' },
      { same: 0, at: 1 }
    ])
  });

  register('one-leg-front-lever', {
    duration: 7, hold: true, focus: ['back', 'core', 'hips'],
    guides: level(FL_Y, -88, 138, 'hips level', 60),
    frames: expand([
      { sh: advLever, at: 0, label: 'Start in an advanced tuck' },
      { same: 0, at: 0.08, label: 'Extend one leg, hips level' },
      { sh: oneLegLever, at: 0.28, key: true, label: 'Leg in line, bar to hips' },
      { same: 2, at: 0.74, label: 'Tuck the knee back in' },
      { same: 0, at: 1 }
    ])
  });

  register('straddle-front-lever', {
    duration: 8, hold: true, focus: ['back', 'core', 'hips'],
    guides: level(FL_Y, -88, 138, 'hips level', 60),
    frames: expand([
      { sh: strRaised, at: 0, label: 'Start high, legs wide' },
      { same: 0, at: 0.06, label: 'Lower as one piece' },
      { sh: strLever, at: 0.34, key: true, label: 'Hips in line, knees locked' },
      { same: 2, at: 0.78, label: 'Pull back up, do not drop' },
      { same: 0, at: 0.94 },
      { same: 0, at: 1 }
    ])
  });

  register('front-lever', {
    duration: 8, hold: true, focus: ['back', 'core', 'shoulders'],
    guides: level(FL_Y, -88, 138, 'body level', 60),
    frames: expand([
      { sh: flRaised, at: 0, label: 'Start high, body straight' },
      { same: 0, at: 0.06, label: 'Lower as one piece' },
      { sh: flLever, at: 0.34, key: true, label: 'Push the bar down, hips in' },
      { same: 2, at: 0.78, label: 'Pull back up, do not drop' },
      { same: 0, at: 0.94 },
      { same: 0, at: 1 }
    ])
  });

  // =====================================================================================================================
  // BACK LEVER FAMILY. Face down, t = 0 at the lever (head toward +x, legs toward -x). The shoulder sits 4.3 on
  // the head side of the bar (phi -86); the arms are straight and reach up behind the body.
  // =====================================================================================================================
  var BL_PHI = -86;
  var BL_Y = BAR[1] + ARM * Math.sin(BL_PHI * Math.PI / 180);

  var invTuck = shape({ t: -60, phi: -72, shrug: 0, spine: 0.4, head: 6,
                        near: tuck(-60, 60, 130), far: tuck(-60, 56, 125) });
  var blTuck = shape({ t: 0, phi: BL_PHI, shrug: -3, spine: 0.4, head: -10,
                       near: tuck(0, 55, 140), far: tuck(0, 50, 135) });
  var blAdv = shape({ t: 0, phi: BL_PHI, shrug: -3, spine: 0.05, head: -10,
                      near: leg(-92, -182), far: leg(-100, -176) });
  var blLever = shape({ t: 0, phi: BL_PHI, shrug: -3, head: -12, near: straight(180) });
  var blRaised = shape({ t: -55, phi: -80, shrug: -3, head: -8, near: straight(125) });    // legs up at 55 degrees
  var blStrLever = shape({ t: 0, phi: BL_PHI, shrug: -3, head: -12, near: straight(186, 0.8), far: straight(174, 0.7) });
  var blStrRaised = shape({ t: -55, phi: -80, shrug: -3, head: -8, near: straight(131, 0.8), far: straight(119, 0.7) });

  register('tuck-back-lever', {
    duration: 8, hold: true, focus: ['shoulders', 'chest', 'arms', 'core'],
    guides: level(BL_Y, -88, 92, 'back level', 55),
    frames: expand([
      { sh: invTuck, at: 0, label: 'Start upside down, tucked' },
      { same: 0, at: 0.06, label: 'Lower your hips slowly' },
      { sh: blTuck, at: 0.36, key: true, label: 'Back level, arms straight' },
      { same: 2, at: 0.78, label: 'Pull your hips back up' },
      { same: 0, at: 0.94 },
      { same: 0, at: 1 }
    ])
  });

  register('advanced-tuck-back-lever', {
    duration: 7, hold: true, focus: ['shoulders', 'chest', 'arms', 'core'],
    guides: level(BL_Y, -88, 92, 'back flat', 55),
    frames: expand([
      { sh: blTuck, at: 0, label: 'Start in a tuck, back level' },
      { same: 0, at: 0.08, label: 'Knees out, flatten your back' },
      { sh: blAdv, at: 0.26, key: true, label: 'Knees under hips, back flat' },
      { same: 2, at: 0.74, label: 'Knees back to your chest' },
      { same: 0, at: 1 }
    ])
  });

  register('straddle-back-lever', {
    duration: 8, hold: true, focus: ['shoulders', 'chest', 'arms', 'hips'],
    guides: level(BL_Y, -138, 92, 'body level', -60),
    frames: expand([
      { sh: blStrRaised, at: 0, label: 'Start high, legs wide' },
      { same: 0, at: 0.06, label: 'Lower as one piece' },
      { sh: blStrLever, at: 0.36, key: true, label: 'Glutes tight, back flat' },
      { same: 2, at: 0.78, label: 'Pull back up, do not drop' },
      { same: 0, at: 0.94 },
      { same: 0, at: 1 }
    ])
  });

  register('back-lever', {
    duration: 8, hold: true, focus: ['shoulders', 'chest', 'arms', 'core'],
    guides: level(BL_Y, -138, 92, 'body level', -60),
    frames: expand([
      { sh: blRaised, at: 0, label: 'Start high, body straight' },
      { same: 0, at: 0.06, label: 'Lower as one piece' },
      { sh: blLever, at: 0.36, key: true, label: 'Squeeze glutes, arms locked' },
      { same: 2, at: 0.78, label: 'Pull back up, do not drop' },
      { same: 0, at: 0.94 },
      { same: 0, at: 1 }
    ])
  });

  // =====================================================================================================================
  // SKIN THE CAT. The torso turns backward about the shoulders without wrapping: 90 (hang), through the level
  // tuck at 180 and the inverted tuck near 270, the level face-down position at 360, to 420 (the German
  // hang: the shoulders stretched open, the body hanging behind the bar). The shoulder swings back from under the
  // bar while the hips pass up and through the arms, and forward again as the feet lower behind.
  // =====================================================================================================================
  var sc0 = shape({ t: 90, phi: -90, shrug: 7, spine: 0.1, near: straight(-80) });
  var sc1 = shape({ t: 112, phi: -93, shrug: 3, spine: 0.35, head: 6, near: tuck(112, 65, 120), far: tuck(112, 60, 115) });
  var sc2 = shape({ t: 180, phi: -100, shrug: -3, spine: 0.35, head: 4, near: tuck(180, 55, 140), far: tuck(180, 50, 135) });
  var sc3 = shape({ t: 245, phi: -112, shrug: 0, spine: 0.4, head: 8, near: tuck(245, 55, 135), far: tuck(245, 50, 130) });
  var sc4 = shape({ t: 295, phi: -105, shrug: 0, spine: 0.3, head: 6, near: tuck(295, 70, 110), far: tuck(295, 65, 105) });
  var sc5 = shape({ t: 350, phi: -92, shrug: -3, spine: 0.1, head: -6, near: tuck(350, 130, 50), far: tuck(350, 125, 45) });
  var sc6 = shape({ t: 420, phi: -80, shrug: -2, spine: -0.1, head: -22, near: tuck(420, 150, 0), far: tuck(420, 148, 0) });

  register('skin-the-cat', {
    duration: 7, focus: ['shoulders', 'core'],
    frames: expand([
      { sh: sc0, at: 0, label: 'Tuck, lean back, hips up' },
      { sh: sc1, at: 0.1, rest: false },
      { sh: sc2, at: 0.19, rest: false },
      { sh: sc3, at: 0.29, rest: false, label: 'Feet through your arms' },
      { sh: sc4, at: 0.37, rest: false },
      { sh: sc5, at: 0.44, rest: false, label: 'Lower your feet behind you' },
      { sh: sc6, at: 0.52, key: true, label: 'Pause, shoulders open' },
      { same: 6, at: 0.64, label: 'Pull knees back through' },
      { same: 5, at: 0.71, rest: false },
      { same: 4, at: 0.77, rest: false },
      { same: 3, at: 0.83, rest: false },
      { same: 2, at: 0.89, rest: false },
      { same: 1, at: 0.94, rest: false },
      { same: 0, at: 0.97 },
      { same: 0, at: 1 }
    ])
  });
})();
